/* 看懂 AI — 單頁 App（hash 路由、無框架、無 build）
 * 路由：#/                         首頁（三級路線）
 *       #/level/<id>              切到某一級
 *       #/v/<videoId>/<段>/<tab>  影片課（tab = watch | terms | quiz）
 *       #/glossary                術語庫
 * 進度只存在這台裝置的 localStorage。播放器邏輯改自 hey-o。
 */
(() => {
  'use strict';

  const $ = (s, el = document) => el.querySelector(s);
  const $$ = (s, el = document) => [...el.querySelectorAll(s)];
  const esc = s => String(s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
  const fmt = sec => { sec = Math.max(0, Math.floor(sec)); const h = Math.floor(sec / 3600), m = Math.floor(sec / 60) % 60, s = String(sec % 60).padStart(2, '0'); return h ? `${h}:${String(m).padStart(2, '0')}:${s}` : `${m}:${s}`; };
  const thumb = id => `https://i.ytimg.com/vi/${id}/mqdefault.jpg`;

  const ICON = {
    play: '<svg viewBox="0 0 24 24"><path d="M8 5.5v13a1 1 0 0 0 1.5.86l10.5-6.5a1 1 0 0 0 0-1.72L9.5 4.64A1 1 0 0 0 8 5.5z"/></svg>',
    back: '<svg viewBox="0 0 24 24"><path d="M15.4 5.4 14 4l-8 8 8 8 1.4-1.4L8.8 12z"/></svg>'
  };

  // ---------- storage ----------
  const KEY = 'learnai.v1';
  const store = (() => {
    let s;
    try { s = JSON.parse(localStorage.getItem(KEY)) || {}; } catch { s = {}; }
    s.done ||= {}; s.quiz ||= {}; s.prefs ||= {};
    s.prefs = { follow: true, rate: 1, level: 'easy', ...s.prefs };
    return s;
  })();
  const save = () => { try { localStorage.setItem(KEY, JSON.stringify(store)); } catch { /* 私密模式：只是不存 */ } };

  let toastTimer;
  function toast(msg, ms = 2600) {
    const t = $('#toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toastTimer); toastTimer = setTimeout(() => (t.hidden = true), ms);
  }

  // ---------- data ----------
  let DATA = null, GLOSSARY = null;
  const cache = {};
  const loadJson = url => fetch(url).then(r => { if (!r.ok) throw new Error(r.status); return r.json(); });
  const loadVideo = async id => (cache[id] ||= await loadJson(`data/lessons/${id}.json`));
  const levelById = id => DATA.levels.find(l => l.id === id);
  const videosOf = level => DATA.videos.filter(v => v.level === level);
  /** 簡單版照 order（由易到難）排，跨影片；沒列到的接在最後 */
  const conceptSeq = level => {
    const all = videosOf(level).flatMap(v => v.parts.map((x, k) => ({ v, x, k, id: `${v.videoId}/${k}` })));
    const order = levelById(level).order || [];
    const rank = c => { const i = order.indexOf(c.id); return i < 0 ? order.length : i; };
    return all.sort((a, b) => rank(a) - rank(b));
  };
  const lessonNo = (v, k) => conceptSeq(v.level).findIndex(c => c.id === `${v.videoId}/${k}`) + 1;
  const donePct = v => v.parts.filter((_, i) => store.done[`${v.videoId}/${i}`]).length / v.parts.length;

  // ---------- YouTube player ----------
  const YTReady = new Promise(res => {
    if (window.YT && window.YT.Player) return res();
    window.onYouTubeIframeAPIReady = () => res();
  });
  // 沒有中文字幕的影片，YouTube 可能自己挑到別國字幕（實測出現阿拉伯文）；改成自動翻成繁中（優先用英文軌，沒有就用第一軌當來源）。
  // setOption('captions') 不在官方文件裡；失效時讀者仍可照提示從齒輪選單切換。每個播放器只設一次，不蓋掉讀者後來的選擇。
  const autoZhSubs = yt => {
    if (yt.zhDone || !yt.getOptions().includes('captions')) return;
    const tracks = yt.getOption('captions', 'tracklist') || [];
    const src = tracks.find(t => /^en/.test(t.languageCode)) || tracks[0];
    if (!src) return;
    yt.zhDone = true;
    yt.setOption('captions', 'track', { languageCode: src.languageCode, translationLanguage: { languageCode: 'zh-Hant', languageName: '中文（繁體）' } });
  };
  const P = {
    yt: null, ready: false, videoId: null, part: null, timer: null, cur: -2, onTick: null, pending: null,
    async mount(videoId, part, zhSubs) {
      this.destroy();
      this.videoId = videoId; this.part = part;
      await YTReady;
      if (this.videoId !== videoId || !$('#player')) return;
      this.yt = new YT.Player('player', {
        videoId,
        playerVars: { playsinline: 1, rel: 0, hl: 'zh-TW', ...(zhSubs ? { cc_load_policy: 1, cc_lang_pref: zhSubs } : { cc_load_policy: 0 }), iv_load_policy: 3, start: Math.floor(part.clipStart) },
        events: {
          onReady: () => {
            this.ready = true; this.yt.setPlaybackRate(store.prefs.rate);
            if (this.pending != null) { this.seek(this.pending); this.pending = null; }
          },
          onStateChange: e => { if (e.data === 1) this.start(); },
          onApiChange: e => { if (!zhSubs) autoZhSubs(e.target); }
        }
      });
    },
    destroy() {
      clearInterval(this.timer); this.timer = null;
      try { this.yt && this.yt.destroy(); } catch { /* iframe 已被移除 */ }
      this.yt = null; this.ready = false; this.cur = -2; this.pending = null; this.videoId = null; this.onTick = null;
    },
    /** 換段（同一支影片不重建播放器） */
    setPart(part) { this.part = part; this.cur = -2; },
    seek(t) {
      if (!this.ready) { this.pending = t; return toast('影片載入中…'); }
      this.yt.seekTo(t, true); this.yt.playVideo(); this.start();
      setTimeout(() => { if (this.ready && ![1, 3].includes(this.yt.getPlayerState())) toast('若沒有開始播放，請先點一下影片畫面'); }, 2000);
    },
    lineAt(t) {
      const ls = this.part.marks; let k = -1;
      for (let i = 0; i < ls.length; i++) { if (ls[i].t <= t + 0.05) k = i; else break; }
      if (t > this.part.clipEnd + 1) return -1;
      return k;
    },
    start() {
      if (this.timer) return;
      this.timer = setInterval(() => {
        if (!this.ready) return;
        const state = this.yt.getPlayerState(), t = this.yt.getCurrentTime();
        // 播到本段結尾：停下來，讓讀者消化（可手動換下一段）
        if (state === 1 && t >= this.part.clipEnd && t < this.part.clipEnd + 1) { this.yt.pauseVideo(); this.onPartEnd && this.onPartEnd(); }
        const k = this.lineAt(t);
        if (k !== this.cur) { this.cur = k; this.onTick && this.onTick(k); }
        if (state !== 1 && state !== 3) { clearInterval(this.timer); this.timer = null; }
      }, 200);
    }
  };

  // ---------- views ----------
  const app = $('#app');
  let view = {};

  function renderHome(levelId) {
    P.destroy();
    if (levelId && levelById(levelId)) { store.prefs.level = levelId; save(); }
    const pref = levelById(store.prefs.level);
    const lv = (pref && (levelId || !pref.section) ? pref : levelById('easy')) || DATA.levels[0];
    const list = videosOf(lv.id), ladder = DATA.levels.filter(l => !l.section), sections = DATA.levels.filter(l => l.section);
    const last = store.last && DATA.videos.find(v => v.videoId === store.last.videoId);
    const minutes = vs => Math.round(vs.reduce((a, v) => a + v.duration, 0) / 60);
    app.innerHTML = `
      <section class="hero">
        <h1>看國外好影片，<br><em>真正看懂 AI</em></h1>
        <p>沒有數學、資工背景也沒關係。從一次一個觀念開始，想深入再往上走。</p>
      </section>
      ${last ? `
      <a class="continue" href="#/v/${last.videoId}/${store.last.part + 1}/${store.last.tab}">
        <img src="${thumb(last.videoId)}" alt="">
        <span><small>繼續上次</small><b>${esc(last.titleZh)}</b><small>${levelById(last.level).unit === 'concept' ? `第 ${lessonNo(last, store.last.part)} 堂` : `第 ${store.last.part + 1} / ${last.parts.length} 段`}</small></span>
      </a>` : ''}
      <div class="levels" role="tablist" aria-label="難度">
        ${ladder.map((l, i) => `
        <a class="level lv-${l.id}" role="tab" href="#/level/${l.id}" aria-selected="${l.id === lv.id}">
          <span class="bars" aria-hidden="true">${[0, 1, 2].map(k => `<i class="${k <= i ? 'on' : ''}"></i>`).join('')}</span>
          <b>${esc(l.name)}</b>
          <span class="tagline">${esc(l.tagline)}</span>
          <small>${l.unit === 'concept' ? `${videosOf(l.id).reduce((a, v) => a + v.parts.length, 0)} 堂短課` : `${videosOf(l.id).length} 部影片`}</small>
        </a>`).join('')}
      </div>
      ${sections.map(l => `
      <a class="toolsbar lv-${l.id}" href="#/level/${l.id}" aria-selected="${l.id === lv.id}">
        <span><b>${esc(l.name)}</b><span class="tagline">${esc(l.tagline)}</span></span>
        <small>${videosOf(l.id).length} 部影片</small>
      </a>`).join('')}
      <section class="track lv-${lv.id}">
        <header>
          <h2>${esc(lv.name)}路線</h2>
          <p>${esc(lv.blurb)}<br><span>適合：${esc(lv.who)}</span></p>
          ${list.length ? `<small>${lv.unit === 'concept' ? `${list.reduce((a, v) => a + v.parts.length, 0)} 堂短課・每堂一個觀念` : `${list.length} 部・約 ${minutes(list)} 分鐘`}・建議照順序看</small>` : ''}
        </header>
        ${list.length && lv.unit === 'concept' ? conceptPath(lv.id) : list.length ? `<ol class="path">
          ${list.map((v, i) => {
            const grp = lv.section && (i === 0 || list[i - 1].product !== v.product) ? PRODUCTS[v.product] : null;
            const pct = donePct(v);
            const next = v.parts.findIndex((_, k) => !store.done[`${v.videoId}/${k}`]);
            return `${grp ? `</ol><h3 class="groupname">${esc(grp[0])}<small>${esc(grp[1])}</small></h3><ol class="path">` : ''}<li>
              <span class="step ${pct === 1 ? 'done' : ''}">${pct === 1 ? '✓' : i + 1}</span>
              <a class="vcard" href="#/v/${v.videoId}/${Math.max(0, next) + 1}/watch">
                <span class="thumb"><img loading="lazy" src="${thumb(v.videoId)}" alt=""><span>${fmt(v.duration)}</span></span>
                <span class="body">
                  <b>${esc(v.titleZh)}</b>
                  <span class="en">${esc(v.title)}</span>
                  <span class="sum">${esc(v.summaryZh)}</span>
                  <span class="meta">${esc(v.channel)}${v.official === false ? '・非官方教學' : ''}${v.year ? `・${v.year} 年的影片` : ''}・${v.parts.length} 段・${v.marks} 個重點</span>
                  ${pct ? `<span class="bar"><i style="width:${Math.round(pct * 100)}%"></i></span>` : ''}
                </span>
              </a>
            </li>`;
          }).join('')}
        </ol>` : '<div class="empty">這條路線的課程準備中</div>'}
        ${lv.zhExtra && lv.zhExtra.length ? `
        <div class="extra">
          <h3>中文延伸觀看</h3>
          <p>本站沒有為這些影片做逐字稿，直接到 YouTube 觀看。</p>
          <ul>${lv.zhExtra.map(x => `<li><a href="https://www.youtube.com/watch?v=${x.id}" target="_blank" rel="noopener"><img loading="lazy" src="${thumb(x.id)}" alt=""><span><b>${esc(x.title)}</b><small>${esc(x.channel)}・${fmt(x.duration)}</small></span></a></li>`).join('')}</ul>
        </div>` : ''}
      </section>
      <footer class="foot">
        影片版權屬原創作者，本站只用 YouTube 官方播放器嵌入播放。喜歡內容請到原頻道訂閱支持。<br>
        中文重點、術語解釋與測驗由 AI 依影片字幕整理，可能有錯，以原影片為準。本站不轉載逐字稿。<br>
        學習進度只存在這台裝置。<a href="https://lab.launchdock.app/">更多藍鴨實作案例 ↗</a>
      </footer>`;
  }

  const PRODUCTS = {
    claude: ['Claude（網頁與手機 App）', '先學怎麼開始用、連接你的信箱和雲端硬碟、整理專案'],
    'claude-code': ['Claude Code（在電腦上動手做事）', '安裝、讓它記住你的規矩（CLAUDE.md）、教它新技能'],
    chatgpt: ['ChatGPT', '開始提問、個人化設定、專案、連接 Google 雲端硬碟、排程任務'],
    gemini: ['Gemini', 'Google 官方教學：在 Gmail 與文件裡用 Gemini、建立自己的 Gems、技能與設定'],
    grok: ['Grok', 'xAI 官方沒有適合一般人的教學，這裡只收一支第三方入門']
  };

  function conceptPath(level) {
    return `<ol class="path concepts">${conceptSeq(level).map(({ v, x, k, id }, n) => {
      const done = !!store.done[id];
      return `<li>
        <span class="step ${done ? 'done' : ''}">${done ? '✓' : n + 1}</span>
        <a class="ccard" href="#/v/${v.videoId}/${k + 1}/watch">
          <b>${esc(x.titleZh)}</b>
          <span class="sum">${esc(x.idea || '')}</span>
          <span class="meta">約 ${Math.max(1, Math.round(x.seconds / 60))} 分鐘・${esc(v.channel)}</span>
        </a>
      </li>`;
    }).join('')}</ol>`;
  }

  const partLabel = (x, i) => `第 ${i + 1} 段・${fmt(x.clipStart)}`;

  const TABS = [
    { id: 'watch', label: '重點' },
    { id: 'terms', label: '術語' },
    { id: 'quiz', label: '自測' }
  ];

  async function renderLesson(videoId, partNo, tab) {
    const meta = DATA.videos.find(v => v.videoId === videoId);
    if (!meta) { location.hash = '#/'; return; }
    let V;
    try { V = await loadVideo(videoId); } catch { app.innerHTML = '<div class="empty">課程載入失敗，請重新整理。</div>'; return; }
    if (!location.hash.startsWith(`#/v/${videoId}`)) return;   // 載入期間使用者已離開
    const k = Math.min(V.parts.length - 1, Math.max(0, partNo - 1));
    const part = V.parts[k];
    const level = levelById(V.level);
    const tabs = TABS.filter(t => t.id !== 'terms' || level.terms)
      .map(t => part.concept && t.id === 'watch' ? { ...t, label: '看影片' } : t);
    if (!tabs.some(t => t.id === tab)) tab = 'watch';
    const sameVideo = view.videoId === videoId && $('#player');
    const samePart = sameVideo && view.part === k;
    view = { videoId, part: k, tab };
    store.last = { videoId, part: k, tab }; store.prefs.level = V.level; save();

    if (!sameVideo) {
      const lv = levelById(V.level);
      app.innerHTML = `
        <div class="lesson lv-${V.level}">
          <div class="left">
            <a href="#/level/${V.level}" class="back">${ICON.back} ${esc(lv.name)}路線</a>
            <div class="stage">
              <div class="video-wrap"><div id="player"></div></div>
              <div class="caption" id="caption" aria-live="off"></div>
            </div>
            <div class="head">
              <h1>${esc(V.titleZh)}</h1>
              <p>${esc(V.title)}・<a href="https://www.youtube.com/watch?v=${V.videoId}" target="_blank" rel="noopener">${esc(V.channel)} ↗</a>${V.year ? `・${V.year} 年的影片，產品現況可能不同` : ''}</p>
            </div>
          </div>
          <div class="right">
            <nav class="parts" id="parts" aria-label="段落"></nav>
            <div class="partinfo" id="partinfo"></div>
            <div class="tabs" role="tablist" id="tabs"></div>
            <div id="body"></div>
          </div>
        </div>`;
      P.mount(videoId, part, V.zhSubs);
    } else if (!samePart) {
      P.setPart(part);
      P.seek(part.clipStart);
    }

    if (!samePart) {
      $('#parts').innerHTML = V.parts.length > 1 && !part.concept ? V.parts.map((x, i) =>
        `<a href="#/v/${videoId}/${i + 1}/${tab}" aria-current="${i === k}" class="${store.done[`${videoId}/${i}`] ? 'done' : ''}"><small>${store.done[`${videoId}/${i}`] ? '✓ ' : ''}${partLabel(x, i)}</small>${esc(x.titleZh)}</a>`).join('') : '';
      const cur = $('#parts [aria-current="true"]');
      if (cur) $('#parts').scrollLeft = cur.offsetLeft - $('#parts').offsetLeft - 8;
      const c = part.concept;
      $('#partinfo').innerHTML = c ? `
        <div class="concept">
          <small>今天只學一件事</small>
          <h2>${esc(part.titleZh)}</h2>
          <p class="idea">${esc(c.idea)}</p>
          <div class="analogy"><b>打個比方：${esc(c.analogy.title)}</b><p>${esc(c.analogy.text)}</p></div>
          <p class="takeaway"><span>記住這句就好</span>${esc(c.takeaway)}</p>
        </div>` : `<h2>${esc(part.titleZh)}</h2><p>${esc(part.summaryZh)}</p>`;
      $('#caption').hidden = !!c;
      $('#caption').className = 'caption';
      $('#caption').innerHTML = '<span class="idle">播放後，這裡會顯示現在講到哪個重點</span>';
    }
    $('#tabs').style.gridTemplateColumns = `repeat(${tabs.length}, 1fr)`;
    $('#tabs').innerHTML = tabs.map(t => {
      const n = t.id === 'watch' ? (part.concept ? null : part.marks.length) : t.id === 'terms' ? part.terms.length : t.id === 'quiz' ? part.quiz.length : null;
      return `<a role="tab" href="#/v/${videoId}/${k + 1}/${t.id}" aria-selected="${t.id === tab}">${t.label}${n != null ? `<small>${n}</small>` : ''}</a>`;
    }).join('');

    P.onTick = i => {
      const m = part.marks[i], cap = $('#caption');
      if (!cap || part.concept) return;
      cap.innerHTML = m ? `<span class="tag">現在講到</span><span class="zh">${esc(m.title)}</span>` : '<span class="idle">第一個重點還沒到</span>';
      cap.classList.toggle('is-mark', !!m);
      highlightRow(i);
    };
    P.onPartEnd = () => toast(k < V.parts.length - 1 ? '這段看完了。看看重點、做個自測，再進下一段' : '整支看完了！做個自測確認一下', 5000);

    ({ watch: tabWatch, terms: tabTerms, quiz: tabQuiz })[tab](V, k);
    // 切分頁/換段時，如果分頁列已經捲到畫面外，就帶回來
    if (sameVideo) {
      const anchor = samePart ? $('#tabs') : part.concept ? $('#partinfo') : $('#parts');
      const top = window.innerWidth < 960 ? $('.stage').getBoundingClientRect().bottom : 56;
      const gap = anchor.getBoundingClientRect().top - top - 8;
      if (gap < 0) window.scrollTo({ top: window.scrollY + gap });
    }
    if (P.ready) P.onTick(P.lineAt(P.yt.getCurrentTime()));
  }

  function highlightRow(i) {
    const box = $('#marks'); if (!box) return;
    $$('li.active', box).forEach(el => el.classList.remove('active'));
    const el = box.querySelector(`li[data-i="${i}"]`); if (!el) return;
    el.classList.add('active');
    if (!store.prefs.follow) return;
    const r = el.getBoundingClientRect();
    const top = window.innerWidth < 960 ? $('.stage').getBoundingClientRect().bottom + 8 : 90;
    if (r.top < top || r.bottom > window.innerHeight - 40) window.scrollTo({ top: window.scrollY + r.top - top - 24, behavior: 'smooth' });
  }

  function nextBar(V, k) {
    const done = !!store.done[`${V.videoId}/${k}`];
    const home = `<a class="btn" href="#/level/${V.level}">回到路線 →</a>`;
    let next;
    if (V.parts[k].concept) {
      const seq = conceptSeq(V.level), nx = seq[seq.findIndex(c => c.id === `${V.videoId}/${k}`) + 1];
      next = nx ? `<a class="btn" href="#/v/${nx.v.videoId}/${nx.k + 1}/watch">下一堂：${esc(nx.x.titleZh)} →</a>` : home;
    } else {
      const list = videosOf(V.level), nv = list[list.findIndex(v => v.videoId === V.videoId) + 1];
      next = k < V.parts.length - 1 ? `<a class="btn" href="#/v/${V.videoId}/${k + 2}/watch">下一段 →</a>`
        : nv ? `<a class="btn" href="#/v/${nv.videoId}/1/watch">下一部：${esc(nv.titleZh)} →</a>` : home;
    }
    return `<div class="nextbar">
      <button class="btn ${done ? 'ok' : 'primary'}" data-done>${done ? '✓ 已看懂這段' : '我看懂這段了'}</button>
      ${next}
    </div>`;
  }
  function bindDone(V, k) {
    const b = $('[data-done]'); if (!b) return;
    b.onclick = () => {
      const key = `${V.videoId}/${k}`;
      if (store.done[key]) delete store.done[key]; else store.done[key] = Date.now();
      save();
      const on = !!store.done[key];
      b.textContent = on ? '✓ 已看懂這段' : '我看懂這段了';
      b.className = `btn ${on ? 'ok' : 'primary'}`;
      const a = $$('#parts a')[k];
      if (a) { a.classList.toggle('done', on); $('small', a).textContent = `${on ? '✓ ' : ''}${partLabel(V.parts[k], k)}`; }
    };
  }

  const subTip = V => V.zhSubs
    ? '這支影片有繁體中文字幕。如果沒出現，點影片上的齒輪 → 字幕 → 選中文（繁體或台灣）。'
    : '播放後字幕會自動翻成中文（機器翻譯，可能不準）。如果沒出現，點影片上的齒輪 → 字幕 → 自動翻譯 → 中文（繁體）。';

  function tabWatch(V, k) {
    const part = V.parts[k], pr = store.prefs;
    $('#body').innerHTML = `
      <div class="toolbar">
        ${part.concept ? `<button class="btn primary" data-t="${part.clipStart}">${ICON.play} 播放這段（約 ${Math.max(1, Math.round((part.clipEnd - part.clipStart) / 60))} 分鐘）</button>`
          : `<button class="chip" data-pref="follow" aria-pressed="${pr.follow}">自動捲動</button>`}
        <button class="chip" data-rate>${pr.rate}× 速度</button>
      </div>
      <p class="tip">${subTip(V)}</p>
      ${part.concept ? '' : `<ol class="marks" id="marks">${part.marks.map((m, i) => `
        <li data-i="${i}">
          <h3>${esc(m.title)}</h3>
          <p>${esc(m.note)}</p>
          <button class="btn small" data-t="${m.t}">${ICON.play} 從 ${fmt(m.t)} 看</button>
        </li>`).join('')}</ol>`}
      ${nextBar(V, k)}`;
    bindDone(V, k);
    $('#body').onclick = e => {
      const at = e.target.closest('[data-t]');
      if (at) P.seek(+at.dataset.t);
      const c = e.target.closest('[data-pref]');
      if (c) { pr[c.dataset.pref] = !pr[c.dataset.pref]; save(); c.setAttribute('aria-pressed', pr[c.dataset.pref]); }
      const r = e.target.closest('[data-rate]');
      if (r) {
        const rates = [1, 1.25, 1.5, 0.75];
        pr.rate = rates[(rates.indexOf(pr.rate) + 1) % rates.length]; save();
        if (P.ready) P.yt.setPlaybackRate(pr.rate);
        r.textContent = `${pr.rate}× 速度`;
      }
    };
  }

  function tabTerms(V, k) {
    const items = V.parts[k].terms;
    $('#body').innerHTML = `
      ${items.length ? `<dl class="terms">${items.map(t => `
        <div><dt>${esc(t.zh)} <i>${esc(t.term)}</i></dt><dd>${esc(t.note)}</dd><button class="btn small" data-t="${t.t}">${ICON.play} ${fmt(t.t)}</button></div>`).join('')}</dl>`
        : '<div class="empty">這段沒有新的術語</div>'}
      <p class="tip"><a href="#/glossary">看全站術語庫 →</a></p>
      ${nextBar(V, k)}`;
    bindDone(V, k);
    $('#body').onclick = null;
    const dl = $('.terms'); if (dl) dl.onclick = e => { const b = e.target.closest('[data-t]'); if (b) P.seek(+b.dataset.t); };
  }

  function tabQuiz(V, k) {
    const part = V.parts[k], key = `${V.videoId}/${k}`;
    $('#body').onclick = null;
    const ans = (store.quiz[key] ||= {});
    const draw = () => {
      const n = part.quiz.length, answered = Object.keys(ans).length;
      const right = part.quiz.filter((q, i) => ans[i] === q.answer).length;
      $('#body').innerHTML = `
        <p class="tip">看完影片後試試看。答錯沒關係，解析會告訴你為什麼。</p>
        <div class="quiz">${part.quiz.map((q, i) => `
          <fieldset>
            <legend>${i + 1}. ${esc(q.q)}</legend>
            ${q.options.map((o, j) => {
              const picked = ans[i] != null;
              const cls = !picked ? '' : j === q.answer ? 'right' : j === ans[i] ? 'wrong' : 'dim';
              return `<button data-q="${i}" data-o="${j}" class="${cls}" ${picked ? 'disabled' : ''}><span>${'ABCD'[j]}</span>${esc(o)}</button>`;
            }).join('')}
            ${ans[i] != null ? `<p class="why">${ans[i] === q.answer ? '✓ 答對了。' : '✗ 再想想。'}${esc(q.why)}</p>` : ''}
          </fieldset>`).join('')}</div>
        ${answered === n ? `<div class="result">答對 ${right} / ${n} 題 <button class="btn small" data-reset>重新作答</button></div>` : ''}
        ${nextBar(V, k)}`;
      bindDone(V, k);
      $('.quiz').onclick = e => {
        const b = e.target.closest('[data-o]'); if (!b) return;
        ans[b.dataset.q] = +b.dataset.o; save(); draw();
      };
      const r = $('[data-reset]');
      if (r) r.onclick = () => { Object.keys(ans).forEach(i => delete ans[i]); save(); draw(); };
    };
    draw();
  }

  async function renderGlossary() {
    P.destroy();
    try { GLOSSARY ||= await loadJson('data/glossary.json'); } catch { app.innerHTML = '<div class="empty">術語庫載入失敗</div>'; return; }
    if (location.hash !== '#/glossary') return;
    app.innerHTML = `
      <section class="hero small"><h1>AI 術語庫</h1><p>共 ${GLOSSARY.length} 個，出自困難級的影片。簡單版和中級不需要背這些。</p></section>
      <input class="search" id="q" type="search" placeholder="搜尋中文或英文，例如：注意力、token" autocomplete="off">
      <div id="glist"></div>`;
    const draw = () => {
      const q = $('#q').value.trim().toLowerCase();
      const items = GLOSSARY.filter(g => !q || `${g.term} ${g.zh} ${g.note}`.toLowerCase().includes(q));
      $('#glist').innerHTML = items.length ? `<dl class="terms wide">${items.map(g => `
        <div><dt>${esc(g.zh)} <i>${esc(g.term)}</i></dt><dd>${esc(g.note)}</dd>
          <span class="from">${g.videos.slice(0, 3).map(id => { const v = DATA.videos.find(x => x.videoId === id); return v ? `<a href="#/v/${id}/1/watch">${esc(v.titleZh)}</a>` : ''; }).join('')}</span></div>`).join('')}</dl>`
        : '<div class="empty">找不到符合的術語</div>';
    };
    $('#q').oninput = draw;
    draw();
  }

  // ---------- router ----------
  function route() {
    const h = location.hash.replace(/^#\/?/, '').split('/');
    $$('[data-nav]').forEach(a => a.classList.toggle('on', a.dataset.nav === h[0]));
    if (h[0] === 'v' && h[1]) {
      const fresh = view.videoId !== h[1];
      renderLesson(h[1], parseInt(h[2], 10) || 1, h[3]);
      if (fresh) window.scrollTo({ top: 0 });
      return;
    }
    view = {};
    if (h[0] === 'glossary') renderGlossary();
    else renderHome(h[0] === 'level' ? h[1] : null);
    window.scrollTo({ top: 0 });
  }

  loadJson('data/index.json').then(d => {
    DATA = d;
    window.addEventListener('hashchange', route);
    route();
  }).catch(() => { app.innerHTML = '<div class="empty">課程資料載入失敗，請檢查網路後重新整理。</div>'; });
})();
