/**
 * Scene Scout UI Panel Controller
 * 1:1 Desktop parity for AMVerge-Extension (CEP)
 */
(function () {
  var PLACEHOLDERS = [
    'sword fight in the rain...',
    'dramatic sunset close-up...',
    'running through neon city at night...',
    'cherry blossoms falling in slow motion...',
    'character looking up at the sky...'
  ];

  var _databases = [];
  var _videosByDb = {};
  var _expandedDbs = {};
  var _backfilledDbs = {};
  var _mode = 'search'; // 'search' | 'flow'
  var _results = [];
  var _flowResults = [];
  var _selectedIds = {};
  var _flowFrom = null; // { path, startMs, endMs }
  var _addFiles = [];
  var _pendingActionAfterDbPrompt = null;
  var _ctxHit = null;
  var _missingHit = null;
  var _renameDbPath = null;
  var _confirmAction = null;
  var _queryImagePath = null;
  var _createDbCustomPath = null;
  var _packInstalled = true;
  var _initialized = false;
  var _placeholderIdx = 0;

  var VIDEO_EXTS = {
    mp4: 1, mkv: 1, mov: 1, avi: 1, webm: 1, m4v: 1, mpg: 1, mpeg: 1,
    ts: 1, m2ts: 1, flv: 1, wmv: 1, ogv: 1, '3gp': 1, vob: 1, rmvb: 1, asf: 1, mxf: 1
  };

  function _$(id) { return document.getElementById(id); }

  function _logErr(scope, err) {
    if (window.ConsolePanel && window.ConsolePanel.log) {
      window.ConsolePanel.log('[Scout:' + scope + '] ' + (err && err.message ? err.message : err));
    }
  }

  function _toast(msg, type) {
    if (typeof window.showToast === 'function') window.showToast(msg, type || 'info');
  }

  function _thumbDataUrl(b64) {
    if (!b64) return '';
    var mime = b64.indexOf('/9j/') === 0 ? 'image/jpeg' : 'image/webp';
    return 'data:' + mime + ';base64,' + b64;
  }

  function _scanVideoFolder(dir, depth, out) {
    if (!window.FileSystem || !window.FileSystem.fs || !window.FileSystem.path || depth > 16) return;
    var fs = window.FileSystem.fs;
    var path = window.FileSystem.path;
    var entries;
    try { entries = fs.readdirSync(dir); } catch (e) { _logErr('scanFolder', e); return; }
    entries.sort(function (a, b) { return a.localeCompare(b, undefined, { numeric: true, sensitivity: 'base' }); });
    for (var i = 0; i < entries.length; i++) {
      var full = path.join(dir, entries[i]);
      var st;
      try { st = fs.statSync(full); } catch (e) { continue; }
      if (st.isDirectory()) {
        _scanVideoFolder(full, depth + 1, out);
      } else {
        var ext = entries[i].split('.').pop().toLowerCase();
        if (VIDEO_EXTS[ext]) out.push(full);
      }
    }
  }

  function _esc(str) {
    return String(str || '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function _basename(p) {
    if (!p) return '';
    return String(p).replace(/\\/g, '/').split('/').pop() || p;
  }

  function _fmtTime(sec) {
    var s = Math.max(0, Number(sec) || 0);
    var m = Math.floor(s / 60);
    var r = Math.floor(s % 60);
    return (m < 10 ? '0' : '') + m + ':' + (r < 10 ? '0' : '') + r;
  }

  function _hitId(hit) {
    return 'scout_' + (hit.database || '') + '_' + (hit.videoPath || '') + '_' + (hit.sceneIndex || 0) + '_' + (hit.startMs || 0);
  }

  function _getDevice() {
    var appS = (window.App && window.App.settings) || {};
    return appS.scoutComputeDevice || 'auto';
  }

  function _getQuality() {
    var appS = (window.App && window.App.settings) || {};
    return appS.scoutIndexingQuality || 'balanced';
  }

  function _showProgress(label, done, total) {
    var wrap = _$('scoutProgressWrap');
    var lbl = _$('scoutProgressLabel');
    var pctEl = _$('scoutProgressPct');
    var fill = _$('scoutProgressFill');
    if (!wrap) return;
    wrap.style.display = '';
    var pct = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
    if (lbl) lbl.textContent = label;
    if (pctEl) pctEl.textContent = pct + '%';
    if (fill) fill.style.width = pct + '%';
  }

  function _hideProgress() {
    var wrap = _$('scoutProgressWrap');
    if (wrap) wrap.style.display = 'none';
  }

  function _showLoadingState(gridId, title, subtitle) {
    var grid = _$(gridId);
    if (!grid) return;
    grid.innerHTML =
      '<div class="scout-loading-card">' +
      '  <div class="scout-spinner"></div>' +
      '  <div class="scout-loading-title">' + _esc(title || 'Searching...') + '</div>' +
      '  <div class="scout-loading-sub">' + _esc(subtitle || 'Scanning indexed scenes...') + '</div>' +
      '  <div class="scout-loading-bar"><div class="scout-loading-bar-fill"></div></div>' +
      '</div>';
  }

  function _setStatus(msg, isError, isFlow) {
    var el = _$(isFlow ? 'scoutFlowStatusMsg' : 'scoutStatusMsg');
    if (!el) return;
    if (!msg) {
      el.style.display = 'none';
      el.textContent = '';
      el.classList.remove('error');
    } else {
      el.style.display = '';
      el.textContent = msg;
      el.classList.toggle('error', !!isError);
    }
  }

  function _syncHeroState() {
    var store = window.ScoutStore.get();
    var hero = _$('scoutHeroView');
    var active = _$('scoutActiveView');
    if (!hero || !active) return;
    if (store.heroDismissed) {
      hero.style.display = 'none';
      active.style.display = '';
    } else {
      hero.style.display = '';
      active.style.display = 'none';
    }
  }

  function _syncSettingsUI() {
    var store = window.ScoutStore.get();
    var topK = store.settings.topK || 24;
    var chips = document.querySelectorAll('#scoutSettingsPopover .scout-chip');
    for (var i = 0; i < chips.length; i++) {
      chips[i].classList.toggle('active', Number(chips[i].getAttribute('data-topk')) === topK);
    }
    var custom = _$('scoutTopKCustom');
    if (custom) custom.value = topK;
    var hideChk = _$('scoutHideSimilarChk');
    if (hideChk) hideChk.checked = store.settings.hideSimilarScenes !== false;
    var edgeChk = _$('scoutSkipEdgesChk');
    if (edgeChk) edgeChk.checked = !!store.settings.skipEpisodeEdges;
    var qSel = _$('scoutQualitySelect');
    if (qSel) qSel.value = _getQuality();
    var dSel = _$('scoutDeviceSelect');
    if (dSel) dSel.value = _getDevice();
  }

  function _syncSelectionUI() {
    var count = Object.keys(_selectedIds).length;
    var lbl = _$('scoutSelCount');
    var btn = _$('scoutImportSelBtn');
    if (lbl) {
      lbl.style.display = count > 0 ? '' : 'none';
      lbl.textContent = count + ' selected';
    }
    if (btn) btn.style.display = count > 0 ? '' : 'none';
  }

  function _populateGpuDevices() {
    if (!window.ScoutHandler || !window.ScoutHandler.listGpuDevices) return;
    window.ScoutHandler.listGpuDevices().then(function (res) {
      var devices = (res && res.devices) || [];
      var sel = _$('scoutDeviceSelect');
      if (!sel || !devices.length) return;
      var cur = _getDevice();
      // Keep base options (auto, gpu, cpu) and append specific devices
      while (sel.options.length > 3) sel.remove(3);
      for (var i = 0; i < devices.length; i++) {
        var d = devices[i];
        var val = d.id || d.device || ('cuda:' + i);
        if (val === 'cpu') continue;
        var opt = document.createElement('option');
        opt.value = val;
        opt.textContent = d.label || ((d.name || val) + (d.backend ? ' (' + d.backend + ')' : ''));
        sel.appendChild(opt);
      }
      sel.value = cur;
      if (window.CustomSelect) window.CustomSelect.syncLabel(sel);
    });
  }

  function _renderDatabases() {
    var list = _$('scoutDbList');
    if (!list) return;
    var store = window.ScoutStore.get();
    var visible = _databases.filter(function (db) {
      return store.unloadedPaths.indexOf(db.path) === -1;
    });

    if (!visible.length) {
      list.innerHTML = '<div class="scout-empty-hint">No collections yet.<br>Click + to create one.</div>';
      return;
    }

    var html = '';
    for (var i = 0; i < visible.length; i++) {
      var db = visible[i];
      var isSel = store.selectedDatabases.indexOf(db.path) !== -1;
      var isExp = !!_expandedDbs[db.path];
      var name = window.ScoutStore.getDisplayName(db);
      var needsUpgrade = db.schemaStatus === 'needs_upgrade';
      var unsupported = db.schemaStatus === 'unsupported_newer';
      var pEsc = _esc(db.path);

      html += '<div class="scout-db-item' + (isSel ? ' selected' : '') + '">';
      html += '  <div class="scout-db-row">';
      html += '    <label class="custom-checkbox"><input type="checkbox"' + (isSel ? ' checked' : '') + (needsUpgrade || unsupported ? ' disabled' : '') + ' data-action="toggle-db" data-path="' + pEsc + '"><span class="checkmark"></span></label>';
      html += '    <span class="scout-db-name" title="' + _esc(name) + '" data-action="expand-db" data-path="' + pEsc + '">' + _esc(name) + '</span>';
      html += '    <button type="button" class="scout-icon-btn" title="Rename" data-action="rename-db" data-path="' + pEsc + '">&#9998;</button>';
      html += '    <button type="button" class="scout-icon-btn" title="Delete collection" data-action="delete-db" data-path="' + pEsc + '" data-name="' + _esc(db.name) + '">&#10005;</button>';
      html += '  </div>';
      html += '  <div class="scout-db-meta">';
      html += '    <span>' + (db.videoCount || 0) + ' vids &middot; ' + (db.sceneCount || 0) + ' scenes</span>';
      if (needsUpgrade) {
        html += '    <button type="button" class="scout-db-badge-warn" data-action="upgrade-db" data-path="' + pEsc + '">Upgrade</button>';
      } else if (unsupported) {
        html += '    <span class="scout-db-badge-warn">Newer DB</span>';
      }
      html += '  </div>';

      if (isExp) {
        var vids = _videosByDb[db.path];
        html += '  <div class="scout-db-videos">';
        if (!vids) {
          html += '    <div class="scout-empty-hint">Loading videos...</div>';
        } else if (!vids.length) {
          html += '    <div class="scout-empty-hint">No videos indexed</div>';
        } else {
          for (var j = 0; j < vids.length; j++) {
            var v = vids[j];
            var hidden = window.ScoutStore.isVideoHidden(v.filepath);
            var vpEsc = _esc(v.filepath);
            html += '    <div class="scout-video-row' + (hidden ? ' hidden-video' : '') + '">';
            html += '      <span class="scout-video-name" title="' + vpEsc + '">' + _esc(v.name || _basename(v.filepath)) + '</span>';
            html += '      <button type="button" class="scout-icon-btn" title="' + (hidden ? 'Show in search' : 'Hide from search') + '" data-action="hide-video" data-path="' + vpEsc + '">' + (hidden ? '&#9675;' : '&#9679;') + '</button>';
            html += '      <button type="button" class="scout-icon-btn" title="Remove video" data-action="delete-video" data-path="' + pEsc + '" data-vid-id="' + v.id + '">&#10005;</button>';
            html += '    </div>';
          }
        }
        html += '  </div>';
      }
      html += '</div>';
    }
    list.innerHTML = html;
  }

  function _applyGridCols(grid) {
    if (!grid) return;
    var cols = window.ScoutStore.get().settings.gridCols || 0;
    grid.style.gridTemplateColumns = cols > 0 ? ('repeat(' + cols + ', minmax(0, 1fr))') : '';
  }

  function _hitStartSec(h) {
    if (!h) return 0;
    if (typeof h.startSec === 'number') return h.startSec;
    if (typeof h.start_sec === 'number') return h.start_sec;
    if (typeof h.startMs === 'number') return h.startMs / 1000;
    if (typeof h.start_ms === 'number') return h.start_ms / 1000;
    return 0;
  }

  function _hitEndSec(h) {
    if (!h) return 0;
    if (typeof h.endSec === 'number') return h.endSec;
    if (typeof h.end_sec === 'number') return h.end_sec;
    if (typeof h.endMs === 'number') return h.endMs / 1000;
    if (typeof h.end_ms === 'number') return h.end_ms / 1000;
    return 0;
  }

  var _hoverVideo = null;
  var _hoverTimer = null;

  function _stopHoverPreview() {
    if (_hoverTimer) { clearTimeout(_hoverTimer); _hoverTimer = null; }
    if (_hoverVideo) {
      try {
        _hoverVideo.pause();
        _hoverVideo.removeAttribute('src');
        _hoverVideo.load();
        if (_hoverVideo.parentNode) _hoverVideo.parentNode.removeChild(_hoverVideo);
      } catch (e) {}
      _hoverVideo = null;
    }
  }

  function _startHoverPreview(card, hit) {
    _stopHoverPreview();
    if (!card || !hit || !hit.videoPath) return;
    var startS = _hitStartSec(hit);
    var endS = _hitEndSec(hit);
    _hoverTimer = setTimeout(function () {
      var v = document.createElement('video');
      v.className = 'scout-hover-video';
      v.muted = true;
      v.playsInline = true;
      v.preload = 'metadata';
      v.onloadedmetadata = function () {
        try {
          v.currentTime = startS;
          var p = v.play();
          if (p && p.catch) p.catch(function () {});
        } catch (e) {}
      };
      v.ontimeupdate = function () {
        if (endS > startS && v.currentTime >= endS) {
          try { v.currentTime = startS; } catch (e) {}
        }
      };
      v.src = window.FileSystem && window.FileSystem.fileUrl
        ? window.FileSystem.fileUrl(hit.videoPath)
        : ('file:///' + String(hit.videoPath).replace(/\\/g, '/').replace(/^\/+/, ''));
      card.appendChild(v);
      _hoverVideo = v;
    }, 180);
  }

  function _buildHitCardHtml(h, i, containerId) {
    var id = _hitId(h);
    var sel = !!_selectedIds[id];
    var thumb = _thumbDataUrl(h.thumbnailB64) || h._fallbackThumb || '';
    var scorePct = typeof h.score === 'number' ? Math.round(h.score * 100) + '%' : '';
    if (h.scoreKind === 'hybrid' && typeof h.textScore === 'number' && typeof h.imageScore === 'number') {
      scorePct += ' (T:' + Math.round(h.textScore * 100) + ' I:' + Math.round(h.imageScore * 100) + ')';
    }
    var timeLbl = _fmtTime(_hitStartSec(h)) + ' - ' + _fmtTime(_hitEndSec(h));

    var html = '<div class="clip-wrapper' + (sel ? ' selected' : '') + '" data-hit-idx="' + i + '" data-grid="' + containerId + '"';
    html += ' onclick="ScoutPanel.onHitClick(event, ' + i + ', \'' + containerId + '\')"';
    html += ' onmouseenter="ScoutPanel.onHitEnter(this, ' + i + ', \'' + containerId + '\')"';
    html += ' onmouseleave="ScoutPanel.onHitLeave()"';
    html += ' oncontextmenu="ScoutPanel.onHitContext(event, ' + i + ', \'' + containerId + '\')">';
    if (thumb) {
      html += '  <img class="clip-thumb" src="' + thumb + '" loading="lazy" alt="">';
    } else {
      html += '  <img class="clip-thumb" data-fallback-idx="' + i + '" src="" alt="" style="background:#141419">';
    }
    if (scorePct) html += '  <span class="scout-hit-score">' + scorePct + '</span>';
    html += '  <div class="clip-overlay">' + _esc(timeLbl) + '</div>';
    html += '  <div class="clip-selection"></div>';
    html += '  <button type="button" class="scout-hit-import-btn" onclick="event.stopPropagation();ScoutPanel.importSingleHit(' + i + ', \'' + containerId + '\')">Import</button>';
    html += '</div>';
    return html;
  }

  function _renderHitsGrid(hits, containerId) {
    var grid = _$(containerId);
    if (!grid) return;
    _applyGridCols(grid);
    if (!hits || !hits.length) {
      grid.innerHTML = '<div class="scout-empty-hint" style="grid-column:1/-1;padding:24px">No matching scenes found.</div>';
      return;
    }

    var INITIAL_BATCH = 60;
    var rendered = Math.min(hits.length, INITIAL_BATCH);
    var html = '';
    for (var i = 0; i < rendered; i++) {
      html += _buildHitCardHtml(hits[i], i, containerId);
    }
    grid.innerHTML = html;

    // Progressive scroll-append for large result sets (>60) to keep Chromium 61 60fps
    grid._scoutRendered = rendered;
    grid._scoutHits = hits;
    if (!grid._scoutScrollBound) {
      grid._scoutScrollBound = true;
      grid.addEventListener('scroll', function () {
        if (!grid._scoutHits || grid._scoutRendered >= grid._scoutHits.length) return;
        if (grid.scrollTop + grid.clientHeight >= grid.scrollHeight - 240) {
          var nextEnd = Math.min(grid._scoutHits.length, grid._scoutRendered + 40);
          var chunk = '';
          for (var j = grid._scoutRendered; j < nextEnd; j++) {
            chunk += _buildHitCardHtml(grid._scoutHits[j], j, containerId);
          }
          grid.insertAdjacentHTML('beforeend', chunk);
          grid._scoutRendered = nextEnd;
        }
      });
    }

    // Trigger fallback ffmpeg thumbnails for any hits missing thumbnailB64
    var missingDbs = {};
    for (var k = 0; k < hits.length; k++) {
      if (!hits[k].thumbnailB64) {
        (function (idx, hit) {
          if (hit.database) missingDbs[hit.database] = true;
          window.ScoutHandler.extractThumbnailMemory(hit.videoPath, hit.startSec).then(function (dataUrl) {
            if (!dataUrl) return;
            hit._fallbackThumb = dataUrl;
            var img = grid.querySelector('img[data-fallback-idx="' + idx + '"]');
            if (img) img.src = dataUrl;
          });
        })(k, hits[k]);
      }
    }

    // Background thumbnail backfill once per database per session
    var dbKeys = Object.keys(missingDbs);
    for (var d = 0; d < dbKeys.length; d++) {
      var dbKey = dbKeys[d];
      if (!_backfilledDbs[dbKey]) {
        _backfilledDbs[dbKey] = true;
        window.ScoutHandler.generateThumbnails(dbKey, { missingOnly: true }).catch(function (e) {
          _logErr('backfillThumbs', e);
        });
      }
    }
  }

  function _getHitsForGrid(gridId) {
    return gridId === 'scoutFlowResultsGrid' ? _flowResults : _results;
  }

  function _importHitsToNLE(hitsList, mode) {
    if (!hitsList || !hitsList.length) return;
    if (!window.__adobe_cep__ || !window.__adobe_cep__.evalScript) {
      _toast('AE / Premiere bridge unavailable outside host app.', 'error');
      return;
    }

    // Check first hit existence
    if (window.FileSystem && window.FileSystem.fileExists && !window.FileSystem.fileExists(hitsList[0].videoPath)) {
      _missingHit = hitsList[0];
      var mp = _$('scoutMissingFilePath');
      if (mp) mp.textContent = _missingHit.videoPath;
      var modal = _$('scoutMissingFileModal');
      if (modal) modal.style.display = 'flex';
      return;
    }

    var autoScale = (window.App && window.App.settings && window.App.settings.autoScale !== false);
    var clips = hitsList.map(function (h) {
      var sIn = _hitStartSec(h);
      var sOut = _hitEndSec(h);
      return {
        filePath: h.videoPath,
        layerName: _basename(h.videoPath).replace(/\.[^.]+$/, '') + '_s' + (h.sceneIndex || 0),
        sourceIn: sIn,
        sourceDuration: Math.max(0.05, sOut - sIn)
      };
    });
    var payload = JSON.stringify({
      mode: mode || 'playhead',
      autoScale: autoScale,
      clips: clips
    });
    window.__adobe_cep__.evalScript('importScenesBatchToAE(' + JSON.stringify(payload) + ')', function (res) {
      try {
        var parsed = JSON.parse(res || '{}');
        if (parsed && (parsed.ok === false || parsed.success === false)) {
          _toast(parsed.message || 'Import failed', 'error');
          return;
        }
      } catch (e) {
        _logErr('batchImport', e);
      }
      _toast('Imported ' + clips.length + ' clip' + (clips.length > 1 ? 's' : '') + ' to timeline.', 'success');
    });
  }

  function _isDbReady(db) {
    if (!db) return false;
    var st = db.schemaStatus || db.schema_status || 'ready';
    return st === 'ready';
  }

  function _ensureSelectedDbs(thenFn) {
    var store = window.ScoutStore.get();
    var ready = _databases.filter(function (db) {
      return _isDbReady(db) && store.unloadedPaths.indexOf(db.path) === -1;
    });
    var active = store.selectedDatabases.filter(function (p) {
      return ready.some(function (db) { return db.path === p; });
    });
    if (active.length > 0) {
      thenFn(active);
      return;
    }
    if (!ready.length) {
      _toast('Create a collection and index at least one video first.', 'error');
      return;
    }
    // Open DB picker prompt
    _pendingActionAfterDbPrompt = thenFn;
    var list = _$('scoutDbPromptList');
    if (list) {
      list.innerHTML = ready.map(function (db) {
        var pEsc = _esc(db.path);
        return '<label class="scout-pop-check"><span class="custom-checkbox"><input type="checkbox" value="' + pEsc + '" checked><span class="checkmark"></span></span><span>' + _esc(window.ScoutStore.getDisplayName(db)) + '</span></label>';
      }).join('');
    }
    var modal = _$('scoutDbPromptModal');
    if (modal) modal.style.display = 'flex';
  }

  function _initSplitter() {
    var splitter = _$('scoutFlowSplitter');
    var topEl = _$('scoutFlowTop');
    var viewEl = _$('scoutFlowView');
    if (!splitter || !topEl || !viewEl) return;
    topEl.style.height = (window.ScoutStore.get().panelSplitPct || 44) + '%';

    splitter.addEventListener('mousedown', function (e) {
      e.preventDefault();
      var rect = viewEl.getBoundingClientRect();
      function onMove(ev) {
        var pct = ((ev.clientY - rect.top) / rect.height) * 100;
        pct = Math.max(25, Math.min(75, pct));
        topEl.style.height = pct + '%';
        window.ScoutStore.setPanelSplitPct(pct);
      }
      function onUp() {
        window.removeEventListener('mousemove', onMove);
        window.removeEventListener('mouseup', onUp);
      }
      window.addEventListener('mousemove', onMove);
      window.addEventListener('mouseup', onUp);
    });
  }

  var LOGO_COLOR_TO_ACCENT = {
    '#7CF2EE': 'ss-logo-light', '#78ECE7': 'ss-logo-light',
    '#4BD1D4': 'ss-logo-base', '#56B7B7': 'ss-logo-mid',
    '#26A4A4': 'ss-logo-dark', '#129B9B': 'ss-logo-deep',
    '#FCC18A': 'ss-logo-white-light', '#F7BA7D': 'ss-logo-white-light',
    '#F5A656': 'ss-logo-white-base', '#FD983F': 'ss-logo-white-base', '#FA8F49': 'ss-logo-white-base',
    '#FB8B39': 'ss-logo-white-mid', '#FB8935': 'ss-logo-white-mid', '#FB7B1E': 'ss-logo-white-mid',
    '#F56E1B': 'ss-logo-white-dark', '#FA6E07': 'ss-logo-white-dark', '#FA6D05': 'ss-logo-white-dark', '#F76610': 'ss-logo-white-dark',
    '#F86306': 'ss-logo-white-deep', '#F45908': 'ss-logo-white-deep'
  };

  function _mountLogo() {
    var el = _$('scoutHeroLogo');
    if (!el || el.innerHTML.trim()) return;
    try {
      var xhr = new XMLHttpRequest();
      xhr.open('GET', './assets/Scene_Scout_logo_full.svg', false);
      xhr.send(null);
      if (xhr.status === 0 || xhr.status === 200) {
        var svg = xhr.responseText || '';
        svg = svg.replace(/<path fill="#FFFFFF"[^>]*>\s*<\/path>/i, '');
        svg = svg.replace(/fill="#FFFFFF"/gi, 'fill="none"');
        svg = svg.replace(/<svg([^>]*?)>/i, function (_m, attrs) {
          var cleaned = attrs
            .replace(/\s(width|height|x|y|enable-background)="[^"]*"/gi, '')
            .replace(/viewBox="[^"]*"/i, 'viewBox="40 300 1145 460"');
          return '<svg' + cleaned + ' class="scene-scout-logo-svg" aria-hidden="true">';
        });
        for (var hex in LOGO_COLOR_TO_ACCENT) {
          if (LOGO_COLOR_TO_ACCENT.hasOwnProperty(hex)) {
            svg = svg.replace(new RegExp('fill="' + hex + '"', 'gi'), 'class="' + LOGO_COLOR_TO_ACCENT[hex] + '"');
          }
        }
        el.innerHTML = svg;
      }
    } catch (e) { }
  }

  window.ScoutPanel = {
    init: function () {
      if (_initialized) return;
      _initialized = true;
      _mountLogo();
      _syncHeroState();
      _syncSettingsUI();
      _initSplitter();
      if (window.CustomSelect) window.CustomSelect.enhanceAll();

      // Start with Collections sidebar collapsed on narrow CEP panels
      var sb = _$('scoutSidebar');
      if (sb && window.innerWidth <= 600) {
        sb.classList.add('collapsed');
      }

      // Delegated events for Collections sidebar (safe with Windows backslash paths)
      var dbList = _$('scoutDbList');
      if (dbList) {
        dbList.addEventListener('change', function (e) {
          var t = e.target;
          if (t && t.getAttribute('data-action') === 'toggle-db') {
            window.ScoutPanel.toggleDbSelect(t.getAttribute('data-path'));
          }
        });
        dbList.addEventListener('click', function (e) {
          var el = e.target;
          while (el && el !== dbList && !el.getAttribute('data-action')) el = el.parentNode;
          if (!el || el === dbList) return;
          var act = el.getAttribute('data-action');
          var p = el.getAttribute('data-path');
          if (act === 'expand-db') window.ScoutPanel.toggleDbExpand(p);
          else if (act === 'rename-db') window.ScoutPanel.renameDb(p);
          else if (act === 'delete-db') window.ScoutPanel.deleteDb(p, el.getAttribute('data-name') || _basename(p));
          else if (act === 'upgrade-db') window.ScoutPanel.upgradeDb(p);
          else if (act === 'hide-video') window.ScoutPanel.toggleHideVideo(p);
          else if (act === 'delete-video') window.ScoutPanel.deleteVideo(p, Number(el.getAttribute('data-vid-id')));
        });
      }

      // Clipboard image paste for Reference Image search
      var scoutPage = _$('page-scout');
      if (scoutPage) {
        scoutPage.addEventListener('paste', function (e) {
          var cd = e.clipboardData;
          if (!cd || !cd.items) return;
          for (var i = 0; i < cd.items.length; i++) {
            var item = cd.items[i];
            if (item.type && item.type.indexOf('image/') === 0) {
              var blob = item.getAsFile();
              if (blob) {
                e.preventDefault();
                window.ScoutPanel._attachPastedImage(blob);
                break;
              }
            }
          }
        });
      }

      // Bind Enter key on search inputs
      var heroInput = _$('scoutHeroInput');
      if (heroInput) {
        heroInput.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') window.ScoutPanel.submitHeroSearch();
        });
      }
      var searchInput = _$('scoutSearchInput');
      if (searchInput) {
        searchInput.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') window.ScoutPanel.runSearch();
        });
        searchInput.addEventListener('input', function () {
          var clearBtn = _$('scoutClearSearchBtn');
          if (clearBtn) clearBtn.style.display = (searchInput.value || _queryImagePath) ? '' : 'none';
          window.ScoutPanel._syncRefImgUI();
        });
      }
      var flowQuery = _$('scoutFlowQueryInput');
      if (flowQuery) {
        flowQuery.addEventListener('keydown', function (e) {
          if (e.key === 'Enter') window.ScoutPanel.runFlowSearch();
        });
      }

      // Close context menu / popover on outside click
      document.addEventListener('click', function (e) {
        var ctx = _$('scoutContextMenu');
        if (ctx && ctx.style.display !== 'none') ctx.style.display = 'none';
        var pop = _$('scoutSettingsPopover');
        var btn = _$('scoutSettingsBtn');
        if (pop && pop.style.display !== 'none' && !pop.contains(e.target) && (!btn || !btn.contains(e.target))) {
          pop.style.display = 'none';
        }
      });

      // Keyboard shortcuts when Scene Scout tab is active
      document.addEventListener('keydown', function (e) {
        var page = _$('page-scout');
        if (!page || !page.classList.contains('active')) return;
        var tag = (e.target && e.target.tagName || '').toLowerCase();
        var inInput = tag === 'input' || tag === 'textarea' || tag === 'select';
        if ((e.key === '/' && !inInput) || ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'f')) {
          var sInp = _$('scoutSearchInput');
          if (sInp) {
            e.preventDefault();
            window.ScoutPanel.enterMode('search');
            sInp.focus();
            sInp.select();
          }
        } else if (e.key === 'Enter' && !inInput) {
          var selKeys = Object.keys(_selectedIds);
          if (selKeys.length > 0) {
            e.preventDefault();
            var list = selKeys.map(function (k) { return _selectedIds[k]; });
            _importHitsToNLE(list, e.shiftKey ? 'span_selected' : 'playhead');
          }
        }
      });

      // Ctrl + wheel over results grid adjusts column count
      ['scoutResultsGrid', 'scoutFlowResultsGrid'].forEach(function (gid) {
        var g = _$(gid);
        if (!g) return;
        g.addEventListener('wheel', function (e) {
          if (!e.ctrlKey) return;
          e.preventDefault();
          var cur = window.ScoutStore.get().settings.gridCols || 3;
          var next = e.deltaY > 0 ? Math.min(8, cur + 1) : Math.max(1, cur - 1);
          window.ScoutStore.updateSettings({ gridCols: next });
          _applyGridCols(_$('scoutResultsGrid'));
          _applyGridCols(_$('scoutFlowResultsGrid'));
        });
      });

      // Rotate placeholder every 5s
      setInterval(function () {
        _placeholderIdx = (_placeholderIdx + 1) % PLACEHOLDERS.length;
        var inp = _$('scoutSearchInput');
        if (inp) inp.placeholder = PLACEHOLDERS[_placeholderIdx];
      }, 5000);

      this.syncVisibility();
    },

    onActivate: function () {
      this.init();
      this.refreshPackStatus();
      this.refreshDatabases();
      _populateGpuDevices();
      _syncSettingsUI();
    },

    syncVisibility: function () {
      var appS = (window.App && window.App.settings) || {};
      var enabled = appS.sceneScoutEnabled !== false;
      var btn = _$('sidebarScoutBtn');
      if (btn) btn.style.display = enabled ? '' : 'none';
      var chk = _$('settingsEnableScout');
      if (chk) chk.checked = enabled;
    },

    toggleEnabled: function (checked) {
      if (window.App && window.App.settings) {
        window.App.settings.sceneScoutEnabled = !!checked;
        if (window.StorageManager) window.StorageManager.saveSettings(window.App.settings);
      }
      this.syncVisibility();
    },

    refreshPackStatus: function () {
      if (!window.ScoutHandler) return;
      window.ScoutHandler.checkPackInstalled('scout').then(function (ok) {
        _packInstalled = ok;
        var banner = _$('scoutPackBanner');
        if (banner) banner.style.display = ok ? 'none' : '';
        var installBtn = _$('settingsInstallScoutBtn');
        if (installBtn) {
          installBtn.textContent = ok ? 'Installed' : 'Install';
          installBtn.disabled = ok;
        }
      });
    },

    installPack: function (kind) {
      if (!window.AiInstallModal || !window.AiInstallModal.openRuntimeJob) {
        _toast('AI Installer modal unavailable.', 'error');
        return;
      }
      var isMl = kind === 'ml';
      window.AiInstallModal.openRuntimeJob({
        title: isMl ? 'Install TransNetV2 (AI)' : 'Install Scene Scout',
        lede: isMl
          ? 'Install <strong>TransNetV2</strong> for AI scene boundary detection.'
          : 'Install <strong>Scene Scout</strong> (SigLIP 2 + PyTorch + OpenCV) to search your library.',
        note: 'Installed into the shared AMVerge Python environment.',
        job: { extras: [isMl ? 'ml' : 'scout'], gpu: true },
        onFinished: function () {
          window.ScoutPanel.refreshPackStatus();
        }
      });
    },

    refreshDatabases: function () {
      if (!window.ScoutHandler) return;
      window.ScoutHandler.listDatabases().then(function (dbs) {
        var list = (dbs || []).slice();
        var store = window.ScoutStore.get();
        var known = {};
        for (var i = 0; i < list.length; i++) known[list[i].path] = true;
        var extPaths = (store.externalPaths || []).filter(function (p) {
          return p && !known[p] && store.unloadedPaths.indexOf(p) === -1;
        });
        var extPromises = extPaths.map(function (p) {
          return window.ScoutHandler.databaseInfo(p).catch(function () { return null; });
        });
        return Promise.all(extPromises).then(function (extDbs) {
          for (var j = 0; j < extDbs.length; j++) {
            if (extDbs[j] && extDbs[j].path && !known[extDbs[j].path]) {
              list.push(extDbs[j]);
              known[extDbs[j].path] = true;
            }
          }
          _databases = list;
          // Auto-select first ready DB if none selected yet
          if (!store.selectedDatabases.length) {
            var firstReady = _databases.find(function (d) { return _isDbReady(d); });
            if (firstReady) window.ScoutStore.setSelectedDatabases([firstReady.path]);
          }
          _renderDatabases();

          // Auto-upgrade legacy DBs if enabled
          var appS = (window.App && window.App.settings) || {};
          if (appS.scoutAutoUpgradeDatabases) {
            var legacy = _databases.filter(function (d) { return d.schemaStatus === 'needs_upgrade'; });
            legacy.forEach(function (d) {
              window.ScoutHandler.upgradeDatabase(d.path, appS.scoutBackupBeforeUpgrade !== false)
                .then(function () { window.ScoutPanel.refreshDatabases(); })
                .catch(function (e) { _logErr('autoUpgrade', e); });
            });
          }
        });
      }).catch(function (err) {
        var list = _$('scoutDbList');
        if (list) list.innerHTML = '<div class="scout-empty-hint">' + _esc(err.message) + '</div>';
      });
    },

    toggleSidebar: function () {
      var sb = _$('scoutSidebar');
      if (sb) sb.classList.toggle('collapsed');
    },

    showHero: function () {
      window.ScoutStore.setHeroDismissed(false);
      _syncHeroState();
    },

    enterMode: function (mode) {
      var store = window.ScoutStore.get();
      var hasReady = _databases.some(function (db) {
        return _isDbReady(db) && store.unloadedPaths.indexOf(db.path) === -1;
      });
      if (!hasReady) {
        _toast('Create a collection and index at least one video first.', 'error');
        return;
      }
      window.ScoutStore.setHeroDismissed(true);
      _syncHeroState();
      this.setMode(mode || 'search');
    },

    setMode: function (mode) {
      _mode = mode === 'flow' ? 'flow' : 'search';
      var sBtn = _$('scoutModeSearchBtn');
      var fBtn = _$('scoutModeFlowBtn');
      var sView = _$('scoutSearchView');
      var fView = _$('scoutFlowView');
      if (sBtn) sBtn.classList.toggle('active', _mode === 'search');
      if (fBtn) fBtn.classList.toggle('active', _mode === 'flow');
      if (sView) sView.style.display = _mode === 'search' ? '' : 'none';
      if (fView) fView.style.display = _mode === 'flow' ? '' : 'none';
    },

    submitHeroSearch: function () {
      var store = window.ScoutStore.get();
      var hasReady = _databases.some(function (db) {
        return _isDbReady(db) && store.unloadedPaths.indexOf(db.path) === -1;
      });
      if (!hasReady) {
        _toast('Create a collection and index at least one video first.', 'error');
        return;
      }
      var heroInput = _$('scoutHeroInput');
      var searchInput = _$('scoutSearchInput');
      var q = heroInput ? heroInput.value.trim() : '';
      if (searchInput) searchInput.value = q;
      this.enterMode('search');
      if (q) this.runSearch();
    },

    _syncRefImgUI: function () {
      var bar = _$('scoutRefImgBar');
      var hybridWrap = _$('scoutHybridWrap');
      var thumb = _$('scoutRefImgThumb');
      var nameEl = _$('scoutRefImgName');
      var slider = _$('scoutHybridSlider');
      var inp = _$('scoutSearchInput');
      var hasText = !!(inp && inp.value.trim());
      if (bar) bar.style.display = _queryImagePath ? 'flex' : 'none';
      if (hybridWrap) hybridWrap.style.display = (_queryImagePath && hasText) ? 'flex' : 'none';
      if (_queryImagePath) {
        if (thumb) thumb.src = window.FileSystem && window.FileSystem.fileUrl ? window.FileSystem.fileUrl(_queryImagePath) : ('file:///' + String(_queryImagePath).replace(/\\/g, '/').replace(/^\/+/, ''));
        if (nameEl) nameEl.textContent = _basename(_queryImagePath);
        if (slider) slider.value = Math.round((window.ScoutStore.get().settings.hybridTextWeight || 0.5) * 100);
      }
      var clearBtn = _$('scoutClearSearchBtn');
      if (clearBtn) clearBtn.style.display = (hasText || _queryImagePath) ? '' : 'none';
    },

    _attachPastedImage: function (blob) {
      if (!window.FileSystem || !window.FileSystem.fs || !window.FileSystem.path || !window.FileSystem.os) return;
      var reader = new FileReader();
      reader.onload = function () {
        try {
          var base64 = String(reader.result || '').split(',')[1];
          if (!base64) return;
          var dir = window.FileSystem.path.join(window.FileSystem.os.tmpdir(), 'amverge_scout_query');
          window.FileSystem.createFolder(dir);
          var outPath = window.FileSystem.path.join(dir, 'pasted_' + Date.now() + '.png');
          window.FileSystem.fs.writeFileSync(outPath, Buffer.from(base64, 'base64'));
          _queryImagePath = outPath;
          window.ScoutPanel._syncRefImgUI();
          _toast('Reference image attached.', 'info');
        } catch (err) {
          _logErr('pasteImage', err);
          _toast('Failed to attach pasted image.', 'error');
        }
      };
      reader.readAsDataURL(blob);
    },

    pickReferenceImage: function () {
      if (!window.FileSystem || !window.FileSystem.openFileDialog) return;
      var file = window.FileSystem.openFileDialog({
        title: 'Select reference image',
        multiple: false,
        extensions: ['png', 'jpg', 'jpeg', 'webp', 'bmp', 'gif']
      });
      if (!file) return;
      _queryImagePath = Array.isArray(file) ? file[0] : file;
      this._syncRefImgUI();
    },

    clearReferenceImage: function () {
      _queryImagePath = null;
      this._syncRefImgUI();
    },

    setHybridWeight: function (val) {
      var w = Math.max(0, Math.min(1, (parseInt(val, 10) || 50) / 100));
      window.ScoutStore.updateSettings({ hybridTextWeight: w });
    },

    clearSearch: function () {
      var inp = _$('scoutSearchInput');
      if (inp) inp.value = '';
      _queryImagePath = null;
      this._syncRefImgUI();
      _results = [];
      _selectedIds = {};
      _syncSelectionUI();
      var grid = _$('scoutResultsGrid');
      if (grid) grid.innerHTML = '';
      _setStatus('', false, false);
    },

    runSearch: function () {
      var inp = _$('scoutSearchInput');
      var query = inp ? inp.value.trim() : '';
      if (!query && !_queryImagePath) return;
      if (!_packInstalled) {
        this.installPack('scout');
        return;
      }
      _ensureSelectedDbs(function (dbs) {
        var store = window.ScoutStore.get();
        _setStatus('', false, false);
        _showLoadingState('scoutResultsGrid', 'Searching scenes...', 'Matching against selected collections');
        window.ScoutHandler.search({
          query: query,
          image: _queryImagePath || null,
          textWeight: store.settings.hybridTextWeight != null ? store.settings.hybridTextWeight : 0.5,
          databases: dbs,
          excludeVideos: store.hiddenVideos,
          topK: store.settings.topK || 24,
          skipEdgesMs: store.settings.skipEpisodeEdges ? 150000 : 0,
          hideSimilar: store.settings.hideSimilarScenes !== false,
          device: _getDevice(),
          onProgress: function (p) {
            if (p && p.stage === 'loading_model') {
              _showLoadingState('scoutResultsGrid', 'Loading AI model...', 'Warming up SigLIP 2 (once per session)');
            }
          }
        }).then(function (res) {
          _results = res.results || [];
          _selectedIds = {};
          _syncSelectionUI();
          var lbl = query ? ('"' + query + '"') : _basename(_queryImagePath);
          _setStatus(_results.length + ' result' + (_results.length === 1 ? '' : 's') + ' for ' + lbl, false, false);
          _renderHitsGrid(_results, 'scoutResultsGrid');
        }).catch(function (err) {
          var grid = _$('scoutResultsGrid');
          if (grid) grid.innerHTML = '';
          _setStatus(err.message || 'Search failed', true, false);
        });
      });
    },

    pickFlowClip: function () {
      if (!window.FileSystem || !window.FileSystem.openFileDialog) return;
      var file = window.FileSystem.openFileDialog({ multiple: false, extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi'] });
      var picked = Array.isArray(file) ? file[0] : file;
      if (!picked) return;
      this.setFlowClip({ path: picked, startMs: null, endMs: null });
    },

    setFlowClip: function (flowObj) {
      _flowFrom = flowObj;
      var nameEl = _$('scoutFlowClipName');
      var vid = _$('scoutFlowVideo');
      var ph = _$('scoutFlowPlaceholder');
      if (nameEl) nameEl.textContent = _basename(flowObj.path);
      if (vid) {
        vid.onloadedmetadata = function () {
          if (flowObj.startMs != null) {
            try { vid.currentTime = flowObj.startMs / 1000; } catch (e) { }
          }
        };
        vid.src = window.FileSystem && window.FileSystem.fileUrl ? window.FileSystem.fileUrl(flowObj.path) : ('file:///' + String(flowObj.path).replace(/\\/g, '/').replace(/^\/+/, ''));
        vid.style.display = 'block';
      }
      if (ph) ph.style.display = 'none';
      this.runFlowSearch();
    },

    runFlowSearch: function () {
      if (!_flowFrom || !_flowFrom.path) {
        _toast('Pick a reference clip first.', 'error');
        return;
      }
      if (!_packInstalled) {
        this.installPack('scout');
        return;
      }
      var qInp = _$('scoutFlowQueryInput');
      var query = qInp ? qInp.value.trim() : '';
      _ensureSelectedDbs(function (dbs) {
        var store = window.ScoutStore.get();
        _setStatus('', false, true);
        _showLoadingState('scoutFlowResultsGrid', 'Matching follow-up scenes...', 'Analyzing motion & visual continuity');
        window.ScoutHandler.search({
          query: query,
          databases: dbs,
          excludeVideos: store.hiddenVideos,
          topK: store.settings.topK || 24,
          skipEdgesMs: store.settings.skipEpisodeEdges ? 150000 : 0,
          hideSimilar: store.settings.hideSimilarScenes !== false,
          flowFrom: _flowFrom,
          device: _getDevice(),
          onProgress: function (p) {
            if (p && p.stage === 'loading_model') {
              _showLoadingState('scoutFlowResultsGrid', 'Loading AI model...', 'Warming up SigLIP 2 (once per session)');
            }
          }
        }).then(function (res) {
          _flowResults = res.results || [];
          _setStatus(_flowResults.length + ' matching scene' + (_flowResults.length === 1 ? '' : 's'), false, true);
          _renderHitsGrid(_flowResults, 'scoutFlowResultsGrid');
        }).catch(function (err) {
          var grid = _$('scoutFlowResultsGrid');
          if (grid) grid.innerHTML = '';
          _setStatus(err.message || 'Flow search failed', true, true);
        });
      });
    },

    // --- Collection CRUD ---
    toggleDbSelect: function (dbPath) {
      window.ScoutStore.toggleSelectedDatabase(dbPath);
      _renderDatabases();
    },

    toggleDbExpand: function (dbPath) {
      _expandedDbs[dbPath] = !_expandedDbs[dbPath];
      _renderDatabases();
      if (_expandedDbs[dbPath] && !_videosByDb[dbPath]) {
        window.ScoutHandler.listVideos(dbPath).then(function (vids) {
          _videosByDb[dbPath] = vids || [];
          _renderDatabases();
        }).catch(function () {
          _videosByDb[dbPath] = [];
          _renderDatabases();
        });
      }
    },

    openCreateModal: function () {
      _createDbCustomPath = null;
      var m = _$('scoutCreateDbModal');
      var inp = _$('scoutNewDbName');
      if (inp) inp.value = '';
      this.updateCreateDbPreview();
      if (m) m.style.display = 'flex';
      if (inp) inp.focus();
    },

    updateCreateDbPreview: function () {
      var el = _$('scoutNewDbPathPreview');
      if (!el) return;
      if (_createDbCustomPath) {
        el.textContent = _createDbCustomPath;
        el.title = _createDbCustomPath;
        return;
      }
      var inp = _$('scoutNewDbName');
      var stem = (inp && inp.value.trim() ? inp.value.trim() : 'collection').replace(/[<>:"/\\|?*]+/g, '_');
      var root = window.ScoutHandler ? window.ScoutHandler.getRoot() : '';
      var full = root && window.FileSystem && window.FileSystem.path
        ? window.FileSystem.path.join(root, stem + '.scoutdb')
        : (stem + '.scoutdb');
      el.textContent = full;
      el.title = full;
    },

    chooseCreateDbLocation: function () {
      if (!window.FileSystem || !window.FileSystem.saveFileDialog) return;
      var inp = _$('scoutNewDbName');
      var stem = (inp && inp.value.trim() ? inp.value.trim() : 'collection').replace(/[<>:"/\\|?*]+/g, '_');
      var chosen = window.FileSystem.saveFileDialog({
        title: 'Choose Scene Scout database location',
        defaultName: stem + '.scoutdb',
        startFolder: window.ScoutHandler ? window.ScoutHandler.getRoot() : '',
        filter: 'Scene Scout Database|*.scoutdb|All files|*.*'
      });
      if (!chosen) return;
      if (!/\.scoutdb$/i.test(chosen)) chosen += '.scoutdb';
      _createDbCustomPath = chosen;
      this.updateCreateDbPreview();
    },

    closeCreateModal: function () {
      var m = _$('scoutCreateDbModal');
      if (m) m.style.display = 'none';
      _createDbCustomPath = null;
    },

    confirmCreateDb: function () {
      var inp = _$('scoutNewDbName');
      var name = inp ? inp.value.trim() : '';
      var target = _createDbCustomPath || name;
      if (!target) return;
      var isExternal = !!_createDbCustomPath;
      this.closeCreateModal();
      window.ScoutHandler.createDatabase(target).then(function (db) {
        if (db && db.path) {
          if (isExternal) window.ScoutStore.addExternalPath(db.path);
          window.ScoutStore.toggleSelectedDatabase(db.path);
        }
        _toast('Created collection "' + (name || _basename(target)) + '"', 'success');
        window.ScoutPanel.refreshDatabases();
      }).catch(function (err) {
        _toast(err.message || 'Failed to create collection', 'error');
      });
    },

    openExistingDb: function () {
      if (!window.FileSystem || !window.FileSystem.openFileDialog) return;
      var file = window.FileSystem.openFileDialog({ multiple: false, extensions: ['scoutdb', 'db', 'scdb'] });
      var picked = Array.isArray(file) ? file[0] : file;
      if (!picked) return;
      window.ScoutHandler.openDatabase(picked).then(function (db) {
        if (db && db.path) {
          window.ScoutStore.addExternalPath(db.path);
          window.ScoutStore.toggleSelectedDatabase(db.path);
        }
        window.ScoutPanel.refreshDatabases();
      }).catch(function (err) {
        _toast(err.message || 'Could not open database', 'error');
      });
    },

    renameDb: function (dbPath) {
      var db = _databases.find(function (d) { return d.path === dbPath; });
      var cur = window.ScoutStore.getDisplayName(db || { path: dbPath, name: '' });
      _renameDbPath = dbPath;
      var inp = _$('scoutRenameDbInput');
      var m = _$('scoutRenameDbModal');
      if (inp) inp.value = cur;
      if (m) m.style.display = 'flex';
      if (inp) { inp.focus(); inp.select(); }
    },

    closeRenameModal: function () {
      var m = _$('scoutRenameDbModal');
      if (m) m.style.display = 'none';
      _renameDbPath = null;
    },

    confirmRenameDb: function () {
      var inp = _$('scoutRenameDbInput');
      if (_renameDbPath && inp) {
        window.ScoutStore.setDisplayName(_renameDbPath, inp.value);
        _renderDatabases();
      }
      this.closeRenameModal();
    },

    openConfirmModal: function (title, desc, onConfirm) {
      _confirmAction = onConfirm;
      var t = _$('scoutConfirmTitle');
      var d = _$('scoutConfirmDesc');
      var m = _$('scoutConfirmModal');
      if (t) t.textContent = title;
      if (d) d.textContent = desc;
      if (m) m.style.display = 'flex';
    },

    closeConfirmModal: function () {
      var m = _$('scoutConfirmModal');
      if (m) m.style.display = 'none';
      _confirmAction = null;
    },

    executeConfirmAction: function () {
      var fn = _confirmAction;
      this.closeConfirmModal();
      if (fn) fn();
    },

    deleteDb: function (dbPath, dbName) {
      this.openConfirmModal('Delete Collection?', 'Delete "' + dbName + '" from disk? This cannot be undone.', function () {
        window.ScoutHandler.deleteDatabase(dbPath).then(function () {
          window.ScoutStore.unloadPath(dbPath);
          delete _videosByDb[dbPath];
          _toast('Deleted collection "' + dbName + '"', 'success');
          window.ScoutPanel.refreshDatabases();
        }).catch(function (err) {
          _toast(err.message || 'Failed to delete collection', 'error');
        });
      });
    },

    upgradeDb: function (dbPath) {
      var appS = (window.App && window.App.settings) || {};
      _showProgress('Upgrading database to v4...', 50, 100);
      window.ScoutHandler.upgradeDatabase(dbPath, appS.scoutBackupBeforeUpgrade !== false).then(function () {
        _hideProgress();
        _toast('Database upgraded to v4.', 'success');
        window.ScoutPanel.refreshDatabases();
      }).catch(function (err) {
        _hideProgress();
        _toast(err.message || 'Upgrade failed', 'error');
      });
    },

    toggleHideVideo: function (videoPath) {
      window.ScoutStore.toggleHiddenVideo(videoPath);
      _renderDatabases();
    },

    deleteVideo: function (dbPath, videoId) {
      this.openConfirmModal('Remove Video?', 'Remove this video from the collection?', function () {
        window.ScoutHandler.deleteVideo(dbPath, videoId).then(function () {
          delete _videosByDb[dbPath];
          window.ScoutPanel.refreshDatabases();
        }).catch(function (err) {
          _toast(err.message || 'Failed to remove video', 'error');
        });
      });
    },

    // --- Add Episodes / Indexing ---
    openAddEpisodesModal: function () {
      _addFiles = [];
      var listEl = _$('scoutAddFilesList');
      if (listEl) listEl.textContent = 'No files selected';
      var sel = _$('scoutAddDbSelect');
      if (sel) {
        var ready = _databases.filter(function (d) { return _isDbReady(d); });
        sel.innerHTML = ready.map(function (d) {
          return '<option value="' + _esc(d.path) + '">' + _esc(window.ScoutStore.getDisplayName(d)) + '</option>';
        }).join('');
        if (window.CustomSelect) {
          window.CustomSelect.enhance(sel);
          window.CustomSelect.syncLabel(sel);
        }
      }
      var m = _$('scoutAddEpisodesModal');
      if (m) m.style.display = 'flex';
    },

    closeAddEpisodesModal: function () {
      var m = _$('scoutAddEpisodesModal');
      if (m) m.style.display = 'none';
    },

    browseAddVideos: function () {
      if (!window.FileSystem || !window.FileSystem.openFileDialog) return;
      var files = window.FileSystem.openFileDialog({ multiple: true, extensions: ['mp4', 'mkv', 'mov', 'webm', 'avi'] });
      if (!files || !files.length) return;
      _addFiles = files;
      this._renderAddFilesList();
    },

    browseAddFolder: function () {
      if (!window.FileSystem || !window.FileSystem.openFolderDialog) return;
      var dir = window.FileSystem.openFolderDialog('Select folder of videos to index');
      if (!dir) return;
      var found = [];
      _scanVideoFolder(dir, 0, found);
      if (!found.length) {
        _toast('No video files found in selected folder.', 'info');
        return;
      }
      _addFiles = found;
      this._renderAddFilesList();
    },

    _renderAddFilesList: function () {
      var listEl = _$('scoutAddFilesList');
      if (!listEl) return;
      if (!_addFiles.length) {
        listEl.textContent = 'No files selected';
        return;
      }
      var preview = _addFiles.slice(0, 40).map(function (f) { return '<div>' + _esc(_basename(f)) + '</div>'; }).join('');
      if (_addFiles.length > 40) {
        preview += '<div style="opacity:0.65">...and ' + (_addFiles.length - 40) + ' more</div>';
      }
      listEl.innerHTML = preview;
    },

    confirmAddEpisodes: function () {
      var dbSel = _$('scoutAddDbSelect');
      var detSel = _$('scoutAddDetectorSelect');
      var dbPath = dbSel ? dbSel.value : '';
      var detector = detSel ? detSel.value : 'keyframe_detection';
      if (!dbPath) {
        _toast('Create a collection first.', 'error');
        return;
      }
      if (!_addFiles.length) {
        _toast('Choose at least one video file.', 'error');
        return;
      }
      this.closeAddEpisodesModal();
      var files = _addFiles.slice();
      var idx = 0;

      function nextFile() {
        if (idx >= files.length) {
          _hideProgress();
          delete _videosByDb[dbPath];
          window.ScoutPanel.refreshDatabases();
          _toast('Finished indexing ' + files.length + ' video(s).', 'success');
          return;
        }
        var file = files[idx++];
        var labelPrefix = '[' + idx + '/' + files.length + '] ' + _basename(file) + ' - ';
        _showProgress(labelPrefix + 'Starting...', 0, 100);
        window.ScoutHandler.addVideo({
          videoPath: file,
          database: dbPath,
          detector: detector,
          quality: _getQuality(),
          device: _getDevice(),
          onProgress: function (p) {
            _showProgress(labelPrefix + (p.stage || 'indexing'), p.done || 0, p.total || 100);
          }
        }).then(function () {
          nextFile();
        }).catch(function (err) {
          _hideProgress();
          _toast(err.message || 'Indexing failed', 'error');
        });
      }
      nextFile();
    },

    cancelOperation: function () {
      window.ScoutHandler.abort();
      _hideProgress();
      _toast('Canceled.', 'info');
    },

    // --- Settings Popover ---
    toggleSettingsPopover: function () {
      var pop = _$('scoutSettingsPopover');
      if (!pop) return;
      var open = pop.style.display === 'none';
      pop.style.display = open ? 'flex' : 'none';
      if (open) _syncSettingsUI();
    },

    setTopK: function (val) {
      var n = Math.max(1, Math.min(500, parseInt(val, 10) || 24));
      window.ScoutStore.updateSettings({ topK: n });
      _syncSettingsUI();
    },

    toggleHideSimilar: function (checked) {
      window.ScoutStore.updateSettings({ hideSimilarScenes: !!checked });
    },

    toggleSkipEdges: function (checked) {
      window.ScoutStore.updateSettings({ skipEpisodeEdges: !!checked });
    },

    setIndexingQuality: function (val) {
      if (window.App && window.App.settings) {
        window.App.settings.scoutIndexingQuality = val;
        if (window.StorageManager) window.StorageManager.saveSettings(window.App.settings);
      }
    },

    setComputeDevice: function (val) {
      if (window.App && window.App.settings) {
        window.App.settings.scoutComputeDevice = val;
        if (window.StorageManager) window.StorageManager.saveSettings(window.App.settings);
      }
      // Reset daemon on device switch
      window.ScoutHandler.unloadModel();
    },

    freeMemory: function () {
      window.ScoutHandler.unloadModel().then(function () {
        _toast('Scene Scout AI memory freed.', 'success');
      });
    },

    // --- DB Prompt Modal ---
    closeDbPromptModal: function () {
      var m = _$('scoutDbPromptModal');
      if (m) m.style.display = 'none';
      _pendingActionAfterDbPrompt = null;
    },

    confirmDbPrompt: function () {
      var chks = document.querySelectorAll('#scoutDbPromptList input[type="checkbox"]:checked');
      var picked = [];
      for (var i = 0; i < chks.length; i++) picked.push(chks[i].value);
      if (!picked.length) return;
      window.ScoutStore.setSelectedDatabases(picked);
      _renderDatabases();
      var fn = _pendingActionAfterDbPrompt;
      this.closeDbPromptModal();
      if (fn) fn(picked);
    },

    // --- Hit Selection, Context Menu & NLE Import ---
    onHitEnter: function (card, idx, gridId) {
      var hits = _getHitsForGrid(gridId);
      if (hits[idx]) _startHoverPreview(card, hits[idx]);
    },

    onHitLeave: function () {
      _stopHoverPreview();
    },

    onHitClick: function (ev, idx, gridId) {
      var hits = _getHitsForGrid(gridId);
      var hit = hits[idx];
      if (!hit) return;
      var id = _hitId(hit);
      var isSel;
      if (_selectedIds[id]) {
        delete _selectedIds[id];
        isSel = false;
      } else {
        _selectedIds[id] = hit;
        isSel = true;
      }
      _syncSelectionUI();
      var grid = _$(gridId);
      var card = grid ? grid.querySelector('.clip-wrapper[data-hit-idx="' + idx + '"]') : null;
      if (card) {
        card.classList.toggle('selected', isSel);
      }
    },

    importSingleHit: function (idx, gridId) {
      var hits = _getHitsForGrid(gridId);
      if (hits[idx]) _importHitsToNLE([hits[idx]]);
    },

    importSelectedToAE: function () {
      var keys = Object.keys(_selectedIds);
      var list = keys.map(function (k) { return _selectedIds[k]; });
      _importHitsToNLE(list);
    },

    onHitContext: function (ev, idx, gridId) {
      ev.preventDefault();
      var hits = _getHitsForGrid(gridId);
      _ctxHit = hits[idx] || null;
      if (!_ctxHit) return;
      var menu = _$('scoutContextMenu');
      if (!menu) return;
      menu.style.left = Math.min(ev.clientX, window.innerWidth - 175) + 'px';
      menu.style.top = Math.min(ev.clientY, window.innerHeight - 130) + 'px';
      menu.style.display = 'flex';
    },

    ctxImport: function () {
      if (_ctxHit) _importHitsToNLE([_ctxHit], 'playhead');
    },

    ctxImportSpan: function () {
      if (_ctxHit) _importHitsToNLE([_ctxHit], 'span_selected');
    },

    ctxFlow: function () {
      if (!_ctxHit) return;
      this.enterMode('flow');
      this.setFlowClip({
        path: _ctxHit.videoPath,
        startMs: _ctxHit.startMs,
        endMs: _ctxHit.endMs
      });
    },

    ctxReveal: function () {
      if (_ctxHit && window.FileSystem && window.FileSystem.revealInExplorer) {
        window.FileSystem.revealInExplorer(_ctxHit.videoPath);
      }
    },

    ctxCopyTime: function () {
      if (!_ctxHit) return;
      var text = _fmtTime(_ctxHit.startSec) + ' - ' + _fmtTime(_ctxHit.endSec);
      try {
        var ta = document.createElement('textarea');
        ta.value = text;
        ta.style.position = 'fixed';
        ta.style.opacity = '0';
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        document.body.removeChild(ta);
        _toast('Copied ' + text, 'info');
      } catch (e) {
        _logErr('copyTime', e);
      }
    },

    // --- Missing File Modal ---
    closeMissingModal: function () {
      var m = _$('scoutMissingFileModal');
      if (m) m.style.display = 'none';
      _missingHit = null;
    },

    relinkMissingFile: function () {
      if (!_missingHit || !window.FileSystem || !window.FileSystem.openFolderDialog) return;
      var dir = window.FileSystem.openFolderDialog();
      if (!dir) return;
      var db = _missingHit.database;
      this.closeMissingModal();
      window.ScoutHandler.relinkDatabase(db, [dir], true).then(function (res) {
        _toast('Relinked ' + (res.relinked || 0) + ' file(s).', 'success');
        window.ScoutPanel.refreshDatabases();
      }).catch(function (err) {
        _toast(err.message || 'Relink failed', 'error');
      });
    },

    removeMissingVideo: function () {
      if (!_missingHit) return;
      var hit = _missingHit;
      this.closeMissingModal();
      window.ScoutHandler.listVideos(hit.database).then(function (vids) {
        var match = (vids || []).find(function (v) { return v.filepath === hit.videoPath; });
        if (match) return window.ScoutHandler.deleteVideo(hit.database, match.id);
      }).then(function () {
        _toast('Removed missing video from collection.', 'info');
        window.ScoutPanel.refreshDatabases();
      }).catch(function () { });
    }
  };
})();
