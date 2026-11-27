/* 참가자·진행자·큰 화면 공용 도우미 */
window.MC = (() => {
  const esc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  let offset = 0;
  const sync = serverNow => { offset = serverNow - Date.now(); };
  const now = () => Date.now() + offset;
  const fmt = ms => {
    const s = Math.max(0, Math.ceil(ms / 1000));
    return String(Math.floor(s / 60)).padStart(2, '0') + ':' + String(s % 60).padStart(2, '0');
  };
  const rand = () => Math.random().toString(36).slice(2) + Date.now().toString(36);
  let memId = null;
  function deviceId() {
    try {
      let id = localStorage.getItem('mc_device');
      if (!id) { id = 'd' + rand(); localStorage.setItem('mc_device', id); }
      return id;
    } catch (_) { return memId || (memId = 'd' + rand()); }
  }
  const store = {
    get(k) { try { return sessionStorage.getItem(k); } catch (_) { return null; } },
    set(k, v) { try { sessionStorage.setItem(k, v); } catch (_) {} }
  };
  const teamMap = st => Object.fromEntries(st.teams.map(t => [t.id, t]));
  const missionMap = st => Object.fromEntries(st.missions.map(m => [m.id, m]));
  const kindLabel = k => (k === 'video' ? '영상' : k === 'any' ? '사진·영상' : '사진');
  const icon = {
    photo: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M9 3 7.2 5H4a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2h16a2 2 0 0 0 2-2V7a2 2 0 0 0-2-2h-3.2L15 3H9zm3 5a5 5 0 1 1 0 10 5 5 0 0 1 0-10zm0 2a3 3 0 1 0 0 6 3 3 0 0 0 0-6z"/></svg>',
    video: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="M4 5h11a2 2 0 0 1 2 2v2.5l4-2.5v10l-4-2.5V17a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V7a2 2 0 0 1 2-2z"/></svg>',
    check: '<svg viewBox="0 0 24 24" width="18" height="18" aria-hidden="true"><path fill="currentColor" d="m9.5 16.2-4.2-4.2-1.4 1.4 5.6 5.6 11-11-1.4-1.4z"/></svg>',
    play: '<svg viewBox="0 0 24 24" width="28" height="28" aria-hidden="true"><path fill="currentColor" d="M8 5v14l11-7z"/></svg>'
  };
  icon.any = icon.photo;
  const media = (s, opts = {}) => s.kind === 'video'
    ? `<video src="${esc(s.url)}#t=0.1" ${opts.controls ? 'controls autoplay' : 'muted'} playsinline preload="metadata"></video>${opts.controls ? '' : `<span class="playmark">${icon.play}</span>`}`
    : `<img src="${esc(s.url)}" alt="" loading="lazy">`;
  let toastTimer;
  function toast(msg, err) {
    let el = document.getElementById('toast');
    if (!el) { el = document.createElement('div'); el.id = 'toast'; el.className = 'toast'; el.setAttribute('role', 'status'); document.body.appendChild(el); }
    el.textContent = msg;
    el.classList.toggle('err', !!err);
    el.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => el.classList.remove('show'), err ? 3800 : 2400);
  }
  const phaseLabel = { ready: '대기 중', playing: '미션 진행 중', ended: '시간 종료', voting: '베스트 컷 투표 중', results: '결과 발표' };
  const medal = r => (r === 1 ? '🥇' : r === 2 ? '🥈' : r === 3 ? '🥉' : r + '위');
  return { esc, sync, now, fmt, deviceId, store, teamMap, missionMap, kindLabel, icon, media, toast, phaseLabel, medal };
})();
