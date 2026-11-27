'use strict';
/*
 * 송년회 미션 챌린지 서버
 * - 참가자: /        (QR 접속 → 조 선택 → 미션 인증 업로드 → 베스트 컷 투표)
 * - 진행자: /host    (PIN 입장 → 시작/연장/종료, 반려, 점수 보정, 설정, ZIP 다운로드)
 * - 큰 화면: /board  (TV·노트북용 타이머 + 점수판 + 사진 슬라이드)
 */
const express = require('express');
const http = require('http');
const path = require('path');
const fs = require('fs');
const crypto = require('crypto');
const multer = require('multer');
const QRCode = require('qrcode');
const archiver = require('archiver');
const { Server } = require('socket.io');
const AI = require('./ai');

const PORT = Number(process.env.PORT) || 3000;
const ADMIN_PIN = String(process.env.ADMIN_PIN || '1234');
const DATA_DIR = process.env.DATA_DIR || path.join(__dirname, 'data');
const UPLOAD_DIR = path.join(DATA_DIR, 'uploads');
const STATE_FILE = path.join(DATA_DIR, 'state.json');
const MAX_MB = Number(process.env.MAX_UPLOAD_MB) || 80;
// 종료 직전에 올리기 시작한 영상이 끝까지 올라갈 수 있도록 주는 여유 시간
const GRACE_MS = 90 * 1000;

fs.mkdirSync(UPLOAD_DIR, { recursive: true });

const COLORS = ['#ff2d8a', '#3bc9ff', '#ffc23d', '#4fe08a', '#b07cff', '#ff7a45', '#22d3c5', '#f4f4f4', '#ff9ad5', '#9be15d'];

// points = 가중치(×1, ×2). 각 미션은 100점 만점으로 심사하고 가중치를 곱해 합산
// judge = 'ai'(AI 자동 채점, 진행자 수정 가능) | 'host'(진행자 직접 심사)
const DEFAULT_MISSIONS = [
  { title: '조원 전원 하트 단체사진', desc: '하트사진을 만드세요', points: 1, kind: 'photo', judge: 'ai' },
  { title: "신발로 'U+' 만들기", desc: '조원들 신발만 써서 글자를 완성', points: 2, kind: 'photo', judge: 'ai' },
  { title: '영화 포스터 패러디', desc: '아는 영화 포스터 하나를 조원들이 재현', points: 2, kind: 'photo', judge: 'ai' },
  { title: '가장 인상적인 사진', desc: '감동 또는 재미! 우리 조가 고른 가장 인상적인 사진 한 장', points: 1, kind: 'photo', judge: 'host' }
];
const DEFAULT_TEAMS = ['CS1실', 'CS2실', '전문실', 'QAA', '강사', '운영'];

const MIME_EXT = {
  'image/jpeg': '.jpg', 'image/png': '.png', 'image/webp': '.webp', 'image/gif': '.gif',
  'image/heic': '.heic', 'image/heif': '.heif',
  'video/mp4': '.mp4', 'video/quicktime': '.mov', 'video/webm': '.webm', 'video/3gpp': '.3gp', 'video/x-m4v': '.m4v'
};

/* ---------- 상태 ---------- */
function defaultState() {
  return {
    title: '2026 리더 송년회 미션 챌린지',
    durationMin: 5,
    teams: DEFAULT_TEAMS.map((n, i) => ({ id: 't' + (i + 1), name: n, color: COLORS[i], size: 0 })),
    missions: DEFAULT_MISSIONS.map((m, i) => ({ id: 'm' + (i + 1), ...m, rubric: m.judge === 'ai' ? AI.defaultRubric(m.title) : '' })),
    voteBonus: [30, 20, 10],
    phase: 'ready', // ready → (playing → ended) × 미션 수 → voting → results
    cur: -1,        // 지금 진행 중인(또는 마지막으로 진행한) 미션 번호, 0부터
    endsAt: null,
    submissions: [],
    votes: {},   // deviceId → submissionId
    devices: {}, // deviceId → teamId
    adjust: {}   // teamId → 진행자 보정 점수
  };
}

let S = defaultState();
try {
  const saved = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'));
  S = { ...S, ...saved };
  // 파일이 사라진 업로드(무료 서버 재시작 등)는 목록에서 정리
  S.submissions = S.submissions.filter(s => fs.existsSync(path.join(UPLOAD_DIR, s.file)));
  if (typeof S.cur !== 'number') S.cur = -1;
  if (S.phase !== 'ready' && S.cur < 0) S.cur = 0;
} catch (_) { /* 첫 실행 */ }

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = STATE_FILE + '.tmp';
    fs.writeFile(tmp, JSON.stringify(S), err => {
      if (!err) fs.rename(tmp, STATE_FILE, () => {});
    });
  }, 300);
}

/* ---------- 계산 ---------- */
const cleanId = v => String(v || '').replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 48);
const str = (v, n) => String(v == null ? '' : v).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const clampInt = (v, lo, hi, d) => { const n = parseInt(v, 10); return Number.isFinite(n) ? Math.min(hi, Math.max(lo, n)) : d; };
const newId = p => p + crypto.randomBytes(4).toString('hex');

function voteRanking() {
  const counts = {};
  for (const sid of Object.values(S.votes)) counts[sid] = (counts[sid] || 0) + 1;
  const list = S.submissions.filter(s => s.status !== 'rejected' && counts[s.id]);
  list.sort((a, b) => counts[b.id] - counts[a.id] || a.at - b.at);
  const distinct = [...new Set(list.map(s => counts[s.id]))];
  return list.map(s => {
    const rank = distinct.indexOf(counts[s.id]) + 1;
    return { submissionId: s.id, teamId: s.teamId, missionId: s.missionId, votes: counts[s.id], rank, bonus: S.voteBonus[rank - 1] || 0 };
  });
}

function latestSubs() {
  const map = {};
  for (const s of S.submissions) {
    if (s.status === 'rejected') continue;
    const k = s.teamId + '|' + s.missionId;
    if (!map[k] || map[k].at <= s.at) map[k] = s;
  }
  return Object.values(map);
}

function computeScores() {
  const rows = {};
  for (const t of S.teams) rows[t.id] = { teamId: t.id, mission: 0, bonus: 0, adjust: S.adjust[t.id] || 0, done: 0, pending: 0 };
  // 조·미션별로 마지막에 올린(반려되지 않은) 인증만 심사 대상
  for (const s of latestSubs()) {
    const m = S.missions.find(x => x.id === s.missionId);
    const r = rows[s.teamId];
    if (!m || !r) continue;
    r.done++;
    if (typeof s.score === 'number') r.mission += Math.round(s.score * m.points);
    else r.pending++;
  }
  if (S.phase === 'results') {
    for (const v of voteRanking()) if (rows[v.teamId]) rows[v.teamId].bonus += v.bonus;
  }
  const list = Object.values(rows).map(r => ({ ...r, total: r.mission + r.bonus + r.adjust }));
  list.sort((a, b) => b.total - a.total || b.done - a.done);
  let prev = null, rank = 0;
  list.forEach((r, i) => { if (r.total !== prev) { rank = i + 1; prev = r.total; } r.rank = rank; });
  return list;
}

const pubSub = s => ({ id: s.id, teamId: s.teamId, missionId: s.missionId, url: '/media/' + s.file, kind: s.kind, status: s.status, at: s.at, score: typeof s.score === 'number' ? s.score : null, note: s.note || '', ai: s.ai || null, aiItems: s.aiItems || null, scoredBy: s.scoredBy || null, aiError: s.ai === 'error' ? (s.aiError || '') : '' });

function buildState(admin) {
  const open = admin || S.phase !== 'ready';
  // 참가자에게는 지금까지 공개된 미션만 보여줌
  const shown = admin ? S.missions : S.phase === 'ready' ? [] : S.missions.slice(0, S.cur + 1);
  const shownIds = new Set(shown.map(m => m.id));
  const members = {};
  for (const t of Object.values(S.devices)) members[t] = (members[t] || 0) + 1;
  const ranking = voteRanking();
  return {
    title: S.title,
    durationMin: S.durationMin,
    phase: S.phase,
    endsAt: S.endsAt,
    serverNow: Date.now(),
    maxMb: MAX_MB,
    voteBonus: S.voteBonus,
    teams: S.teams.map(t => ({ ...t, members: members[t.id] || 0 })),
    missionCount: S.missions.length,
    cur: S.cur,
    currentMissionId: S.missions[S.cur] ? S.missions[S.cur].id : null,
    missions: shown,
    submissions: open ? S.submissions.filter(x => admin || shownIds.has(x.missionId)).map(pubSub) : [],
    scores: computeScores(),
    voteCount: Object.keys(S.votes).length,
    ai: admin ? (AI.provider() ? AI.provider().label : null) : undefined,
    voteResults: admin || S.phase === 'results' ? ranking.slice(0, 12) : null
  };
}

/* ---------- 서버 ---------- */
const app = express();
app.set('trust proxy', true);
const server = http.createServer(app);
const io = new Server(server, { maxHttpBufferSize: 1e6 });

let bcTimer = null;
function broadcast() {
  if (bcTimer) return;
  bcTimer = setTimeout(() => {
    bcTimer = null;
    io.to('players').emit('state', buildState(false));
    io.to('admin').emit('state', buildState(true));
  }, 60);
}

app.use((req, res, next) => { res.set('X-Content-Type-Options', 'nosniff'); next(); });
app.get('/host', (req, res) => res.sendFile(path.join(__dirname, 'public', 'host.html')));
app.get('/board', (req, res) => res.sendFile(path.join(__dirname, 'public', 'board.html')));
app.use(express.static(path.join(__dirname, 'public'), { maxAge: '5m' }));
app.use('/media', express.static(UPLOAD_DIR, { maxAge: '7d', fallthrough: false }));
app.get('/healthz', (req, res) => res.send('ok'));

app.get('/qr.svg', async (req, res) => {
  const url = `${req.protocol}://${req.get('host')}/`;
  try {
    const svg = await QRCode.toString(url, { type: 'svg', margin: 1, errorCorrectionLevel: 'M', color: { dark: '#1a0f1f', light: '#ffffff' } });
    res.type('image/svg+xml').set('Cache-Control', 'no-store').send(svg);
  } catch (e) { res.status(500).end(); }
});

const upload = multer({
  storage: multer.diskStorage({
    destination: UPLOAD_DIR,
    filename: (req, file, cb) => {
      let ext = MIME_EXT[file.mimetype];
      if (!ext) {
        const e = path.extname(file.originalname || '').toLowerCase();
        ext = /^\.[a-z0-9]{1,5}$/.test(e) ? e : '.bin';
      }
      cb(null, Date.now() + '_' + crypto.randomBytes(5).toString('hex') + ext);
    }
  }),
  limits: { fileSize: MAX_MB * 1024 * 1024, files: 1, fields: 10 },
  fileFilter: (req, file, cb) => cb(null, !!MIME_EXT[file.mimetype] || /^video\//.test(file.mimetype))
});

app.post('/api/upload', (req, res) => {
  upload.single('file')(req, res, err => {
    const fail = (code, msg) => {
      if (req.file) fs.unlink(req.file.path, () => {});
      res.status(code).json({ ok: false, error: msg });
    };
    if (err) return fail(400, err.code === 'LIMIT_FILE_SIZE' ? `파일이 너무 커요 (최대 ${MAX_MB}MB)` : '업로드에 실패했어요');
    if (!req.file) return fail(400, '사진 또는 영상 파일만 올릴 수 있어요');
    const now = Date.now();
    const open = S.phase === 'playing' || (S.phase === 'ended' && S.endsAt && now < S.endsAt + GRACE_MS);
    if (!open) return fail(409, '미션 시간이 끝났어요');
    const teamId = cleanId(req.body.teamId), missionId = cleanId(req.body.missionId);
    const team = S.teams.find(t => t.id === teamId);
    const mission = S.missions.find(m => m.id === missionId);
    if (!team || !mission) return fail(400, '조 또는 미션 정보가 맞지 않아요');
    if (!S.missions[S.cur] || S.missions[S.cur].id !== mission.id) return fail(409, '지금 진행 중인 미션에만 올릴 수 있어요');
    const kind = req.file.mimetype.startsWith('video/') ? 'video' : 'photo';
    if (mission.kind !== 'any' && mission.kind !== kind) {
      return fail(400, mission.kind === 'video' ? '이 미션은 영상으로 올려주세요' : '이 미션은 사진으로 올려주세요');
    }
    const sub = { id: newId('s'), teamId, missionId, file: req.file.filename, kind, mime: req.file.mimetype, status: 'ok', at: now, deviceId: cleanId(req.body.deviceId) };
    S.submissions.push(sub);
    // AI 채점은 자동으로 하지 않고 진행자가 'AI 채점 시작'을 눌렀을 때 실행
    save();
    broadcast();
    res.json({ ok: true, submission: pubSub(sub) });
  });
});

const safeName = s => String(s).replace(/[\\/:*?"<>|\u0000-\u001f]/g, '_').trim().slice(0, 40) || '_';

app.get('/api/export.zip', (req, res) => {
  if (String(req.query.pin || '') !== ADMIN_PIN) return res.status(403).send('진행자 PIN이 필요해요');
  res.attachment('mission-challenge.zip');
  const zip = archiver('zip', { store: true });
  zip.on('error', e => res.destroy(e));
  zip.pipe(res);
  const counter = {};
  for (const s of S.submissions) {
    const t = S.teams.find(x => x.id === s.teamId);
    const mi = S.missions.findIndex(x => x.id === s.missionId);
    const m = S.missions[mi];
    const key = s.teamId + s.missionId;
    counter[key] = (counter[key] || 0) + 1;
    const dir = s.status === 'rejected' ? '_반려/' : '';
    const name = `${dir}${safeName(t ? t.name : s.teamId)}/${String(mi + 1).padStart(2, '0')}_${safeName(m ? m.title : s.missionId)}_${counter[key]}${path.extname(s.file)}`;
    const fp = path.join(UPLOAD_DIR, s.file);
    if (fs.existsSync(fp)) zip.file(fp, { name });
  }
  const summary = computeScores().map(r => {
    const t = S.teams.find(x => x.id === r.teamId);
    return `${r.rank}위\t${t ? t.name : r.teamId}\t총 ${r.total}점 (미션 ${r.mission} + 베스트컷 ${r.bonus} + 보정 ${r.adjust}) · 완료 ${r.done}/${S.missions.length}`;
  }).join('\n');
  zip.append('﻿' + S.title + '\n\n' + summary + '\n', { name: '최종점수.txt' });
  zip.finalize();
});

/* ---------- 실시간 ---------- */
io.on('connection', socket => {
  const reply = (ack, v) => { if (typeof ack === 'function') ack(v); };

  socket.on('hello', (p, ack) => {
    p = p || {};
    if (p.role === 'host') {
      if (String(p.pin || '') !== ADMIN_PIN) return reply(ack, { ok: false, error: 'PIN이 맞지 않아요' });
      socket.data.admin = true;
      socket.join('admin');
      reply(ack, { ok: true });
      return socket.emit('state', buildState(true));
    }
    socket.join('players');
    const did = cleanId(p.deviceId);
    socket.data.deviceId = did;
    reply(ack, { ok: true, teamId: did && S.devices[did] && S.teams.some(t => t.id === S.devices[did]) ? S.devices[did] : null, myVote: did ? S.votes[did] || null : null });
    socket.emit('state', buildState(false));
  });

  socket.on('pickTeam', (p, ack) => {
    const did = socket.data.deviceId;
    const teamId = cleanId(p && p.teamId);
    if (!did) return reply(ack, { ok: false, error: '다시 접속해주세요' });
    if (!S.teams.some(t => t.id === teamId)) return reply(ack, { ok: false, error: '없는 조예요' });
    if (S.devices[did] && S.devices[did] !== teamId && S.phase !== 'ready') {
      return reply(ack, { ok: false, error: '게임 중에는 조를 바꿀 수 없어요' });
    }
    S.devices[did] = teamId;
    save(); broadcast();
    reply(ack, { ok: true, teamId });
  });

  socket.on('vote', (p, ack) => {
    const did = socket.data.deviceId;
    if (S.phase !== 'voting') return reply(ack, { ok: false, error: '지금은 투표 시간이 아니에요' });
    const myTeam = did && S.devices[did];
    if (!myTeam) return reply(ack, { ok: false, error: '먼저 조를 선택해주세요' });
    const sub = S.submissions.find(s => s.id === cleanId(p && p.submissionId));
    if (!sub || sub.status === 'rejected') return reply(ack, { ok: false, error: '투표할 수 없는 컷이에요' });
    if (sub.teamId === myTeam) return reply(ack, { ok: false, error: '우리 조 작품에는 투표할 수 없어요' });
    S.votes[did] = sub.id;
    save(); broadcast();
    reply(ack, { ok: true, myVote: sub.id });
  });

  const adminOn = (ev, fn) => socket.on(ev, (p, ack) => {
    if (!socket.data.admin) return reply(ack, { ok: false, error: '진행자만 할 수 있어요' });
    try {
      fn(p || {});
      save(); broadcast();
      reply(ack, { ok: true });
    } catch (e) { reply(ack, { ok: false, error: e.message }); }
  });

  adminOn('admin:start', () => {
    if (S.phase !== 'ready') throw new Error('대기 중일 때만 시작할 수 있어요');
    S.cur = 0;
    S.phase = 'playing';
    S.endsAt = Date.now() + S.durationMin * 60000;
  });
  adminOn('admin:next', () => {
    if (S.phase !== 'ended') throw new Error('지금 미션이 끝난 뒤에 다음 미션을 시작할 수 있어요');
    if (S.cur >= S.missions.length - 1) throw new Error('마지막 미션까지 끝났어요');
    S.cur++;
    S.phase = 'playing';
    S.endsAt = Date.now() + S.durationMin * 60000;
  });
  adminOn('admin:addTime', p => {
    const sec = clampInt(p.sec, 10, 3600, 60);
    if (S.phase === 'playing') S.endsAt += sec * 1000;
    else if (S.phase === 'ended') { S.phase = 'playing'; S.endsAt = Date.now() + sec * 1000; }
    else throw new Error('진행 중이거나 종료 직후에만 연장할 수 있어요');
  });
  adminOn('admin:end', () => {
    if (S.phase !== 'playing') throw new Error('진행 중이 아니에요');
    S.phase = 'ended'; S.endsAt = Date.now();
  });
  adminOn('admin:voting', () => {
    if (S.phase !== 'ended' && S.phase !== 'playing' && S.phase !== 'results') throw new Error('미션이 끝난 뒤에 투표를 열 수 있어요');
    if (S.phase === 'playing') S.endsAt = Date.now();
    S.phase = 'voting';
  });
  adminOn('admin:results', () => {
    if (S.phase !== 'voting') throw new Error('투표 중일 때만 결과를 공개할 수 있어요');
    S.phase = 'results';
  });
  adminOn('admin:status', p => {
    const sub = S.submissions.find(s => s.id === cleanId(p.id));
    if (!sub) throw new Error('없는 인증이에요');
    sub.status = p.status === 'rejected' ? 'rejected' : 'ok';
  });
  adminOn('admin:aiScoreAll', p => {
    if (!AI.provider()) throw new Error('AI 키가 설정되지 않았어요 (Render 환경변수 확인)');
    const mid = p.missionId ? cleanId(p.missionId) : null;
    const targets = latestSubs().filter(s => {
      const m = S.missions.find(x => x.id === s.missionId);
      return m && m.judge !== 'host' && s.kind === 'photo' && typeof s.score !== 'number'
        && s.ai !== 'queued' && s.ai !== 'running' && (!mid || s.missionId === mid);
    });
    if (!targets.length) throw new Error('AI로 채점할 사진이 없어요');
    for (const s of targets) { delete s.aiError; queueAi(s.id); }
  });
  adminOn('admin:rescore', p => {
    const sub = S.submissions.find(s => s.id === cleanId(p.id));
    if (!sub) throw new Error('없는 인증이에요');
    if (!AI.provider()) throw new Error('AI 키가 설정되지 않았어요 (Render 환경변수 확인)');
    if (sub.kind !== 'photo') throw new Error('영상은 진행자가 직접 채점해 주세요');
    delete sub.score; delete sub.note; delete sub.aiItems; delete sub.scoredBy; delete sub.aiError;
    queueAi(sub.id);
  });
  adminOn('admin:score', p => {
    const sub = S.submissions.find(s => s.id === cleanId(p.id));
    if (!sub) throw new Error('없는 인증이에요');
    if (p.score === null || p.score === '') { delete sub.score; delete sub.note; delete sub.scoredBy; delete sub.aiItems; return; }
    const n = Number(p.score);
    if (!Number.isFinite(n)) throw new Error('점수는 0~100 사이 숫자로 입력해 주세요');
    sub.score = Math.max(0, Math.min(100, Math.round(n)));
    sub.note = str(p.note, 120) || '진행자 심사';
    sub.scoredBy = 'host';
    if (sub.ai) sub.ai = 'done';
  });
  adminOn('admin:teamSize', p => {
    const t = S.teams.find(x => x.id === cleanId(p.teamId));
    if (!t) throw new Error('없는 조예요');
    t.size = clampInt(p.size, 0, 99, 0);
  });
  adminOn('admin:adjust', p => {
    const t = S.teams.find(x => x.id === cleanId(p.teamId));
    if (!t) throw new Error('없는 조예요');
    S.adjust[t.id] = (S.adjust[t.id] || 0) + clampInt(p.delta, -10, 10, 0);
  });
  function removeSubs(pred) {
    const gone = S.submissions.filter(pred);
    if (!gone.length) return 0;
    const ids = new Set(gone.map(x => x.id));
    for (const x of gone) fs.unlink(path.join(UPLOAD_DIR, x.file), () => {});
    S.submissions = S.submissions.filter(x => !ids.has(x.id));
    for (const [d, sid] of Object.entries(S.votes)) if (ids.has(sid)) delete S.votes[d];
    return gone.length;
  }
  adminOn('admin:deleteSub', p => {
    const id = cleanId(p.id);
    if (!removeSubs(x => x.id === id)) throw new Error('없는 인증이에요');
  });
  const keepCur = fn => {
    const curId = S.missions[S.cur] && S.missions[S.cur].id;
    fn();
    if (S.cur < 0) return;
    const i = S.missions.findIndex(m => m.id === curId);
    S.cur = i >= 0 ? i : Math.min(S.cur, S.missions.length - 1);
  };
  adminOn('admin:deleteMission', p => keepCur(() => {
    const id = cleanId(p.id);
    if (!S.missions.some(m => m.id === id)) throw new Error('없는 미션이에요');
    if (S.missions.length <= 1) throw new Error('미션이 하나 이상 있어야 해요');
    S.missions = S.missions.filter(m => m.id !== id);
    removeSubs(x => x.missionId === id);
  }));
  adminOn('admin:settings', p => keepCur(() => {
    const names = Array.isArray(p.teams) ? p.teams.slice(0, 12) : [];
    if (names.length < 2) throw new Error('조는 2개 이상이어야 해요');
    if (S.phase !== 'ready' && names.length !== S.teams.length) throw new Error('조 개수는 대기 중일 때만 바꿀 수 있어요 (조 이름은 바꿀 수 있어요)');
    const ms = (Array.isArray(p.missions) ? p.missions.slice(0, 30) : [])
      .map(m => ({
        id: S.missions.some(x => x.id === cleanId(m.id)) ? cleanId(m.id) : newId('m'),
        title: str(m.title, 40), desc: str(m.desc, 80),
        points: clampInt(m.points, 1, 5, 1),
        kind: ['photo', 'video', 'any'].includes(m.kind) ? m.kind : 'photo',
        judge: m.judge === 'host' ? 'host' : 'ai',
        rubric: String(m.rubric == null ? '' : m.rubric).slice(0, 4000)
      }))
      .filter(m => m.title);
    if (!ms.length) throw new Error('미션이 하나 이상 있어야 해요');
    S.title = str(p.title, 40) || S.title;
    S.durationMin = clampInt(p.durationMin, 1, 120, S.durationMin);
    const sizes = Array.isArray(p.sizes) ? p.sizes : [];
    S.teams = names.map((n, i) => ({ id: 't' + (i + 1), name: str(n, 16) || `${i + 1}조`, color: COLORS[i % COLORS.length], size: clampInt(sizes[i], 0, 99, 0) }));
    const keep = new Set(ms.map(m => m.id));
    S.missions = ms;
    removeSubs(x => !keep.has(x.missionId) || !S.teams.some(t => t.id === x.teamId));
    for (const [d, t] of Object.entries(S.devices)) if (!S.teams.some(x => x.id === t)) delete S.devices[d];
    for (const t of Object.keys(S.adjust)) if (!S.teams.some(x => x.id === t)) delete S.adjust[t];
  }));
  adminOn('admin:reset', p => {
    for (const s of S.submissions) fs.unlink(path.join(UPLOAD_DIR, s.file), () => {});
    S.submissions = []; S.votes = {}; S.adjust = {};
    S.phase = 'ready'; S.endsAt = null; S.cur = -1;
    if (p.clearTeams) S.devices = {};
  });
});

/* ---------- AI 채점 대기열 ---------- */
const aiQueue = [];
let aiRunning = 0;
function queueAi(id) {
  const sub = S.submissions.find(s => s.id === id);
  if (!sub) return;
  sub.ai = 'queued';
  if (!aiQueue.includes(id)) aiQueue.push(id);
  pumpAi();
}
function pumpAi() {
  while (aiRunning < 2 && aiQueue.length) {
    const id = aiQueue.shift();
    const sub = S.submissions.find(s => s.id === id);
    if (!sub) continue;
    const mission = S.missions.find(m => m.id === sub.missionId);
    const team = S.teams.find(t => t.id === sub.teamId);
    if (!mission || !team) { delete sub.ai; continue; }
    aiRunning++;
    sub.ai = 'running'; broadcast();
    AI.scorePhoto({ filePath: path.join(UPLOAD_DIR, sub.file), mime: sub.mime, mission, teamName: team.name, teamSize: team.size })
      .then(r => {
        const cur = S.submissions.find(s => s.id === id);
        if (!cur || cur.scoredBy === 'host') return;
        cur.score = r.total;
        cur.aiItems = r.items;
        cur.note = r.invalid ? '무효 판정 — 진행자 확인 필요' : r.comment;
        cur.scoredBy = 'ai';
        cur.ai = r.invalid ? 'invalid' : 'done';
      })
      .catch(e => {
        const cur = S.submissions.find(s => s.id === id);
        if (cur) { cur.ai = 'error'; cur.aiError = String(e.message || e).slice(0, 200); }
        console.error('[AI 채점 실패]', e.message || e);
      })
      .finally(() => { aiRunning--; save(); broadcast(); pumpAi(); });
  }
}
// 재시작 때 채점이 끝나지 않은 사진은 다시 대기열에
for (const s of S.submissions) if (s.ai === 'queued' || s.ai === 'running') setTimeout(() => queueAi(s.id), 1000);

setInterval(() => {
  if (S.phase === 'playing' && S.endsAt && Date.now() >= S.endsAt) {
    S.phase = 'ended';
    save(); broadcast();
  }
}, 500);

server.listen(PORT, () => {
  console.log(`미션 챌린지 서버 실행: http://localhost:${PORT}  (진행자: /host, 큰 화면: /board)`);
  if (!process.env.ADMIN_PIN) console.log('⚠ ADMIN_PIN 환경변수가 없어 기본 PIN 1234를 사용합니다.');
  const ap = AI.provider();
  console.log(ap ? `AI 채점 켜짐: ${ap.label}${ap.model ? ' (' + ap.model + ')' : ''}` : 'AI 키 없음: 진행자가 직접 채점합니다.');
});
