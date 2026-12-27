/**
 * Scene Scout persisted state store
 * Mirrors Desktop AMVerge's useSceneScoutStore (amverge.scenescout.v1)
 */
(function () {
  var STORAGE_KEY = 'amverge_scout_v1';

  var DEFAULT_STATE = {
    settings: {
      topK: 24,
      skipEpisodeEdges: false,
      hideSimilarScenes: true,
      hybridTextWeight: 0.5,
      gridCols: 0
    },
    openedDatabase: null,
    selectedDatabases: [],
    hiddenVideos: [],
    externalPaths: [],
    unloadedPaths: [],
    displayNames: {},
    heroDismissed: false,
    panelSplitPct: 44
  };

  var _state = null;

  function _clone(obj) {
    try { return JSON.parse(JSON.stringify(obj)); } catch (e) { return obj; }
  }

  function _load() {
    var base = _clone(DEFAULT_STATE);
    try {
      var raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        var parsed = JSON.parse(raw);
        if (parsed && typeof parsed === 'object') {
          if (parsed.settings && typeof parsed.settings === 'object') {
            base.settings.topK = typeof parsed.settings.topK === 'number' ? parsed.settings.topK : 24;
            base.settings.skipEpisodeEdges = !!parsed.settings.skipEpisodeEdges;
            base.settings.hideSimilarScenes = parsed.settings.hideSimilarScenes !== false;
            base.settings.hybridTextWeight = typeof parsed.settings.hybridTextWeight === 'number' ? parsed.settings.hybridTextWeight : 0.5;
            base.settings.gridCols = typeof parsed.settings.gridCols === 'number' ? parsed.settings.gridCols : 0;
          }
          if (parsed.openedDatabase) base.openedDatabase = parsed.openedDatabase;
          if (Array.isArray(parsed.selectedDatabases)) base.selectedDatabases = parsed.selectedDatabases;
          if (Array.isArray(parsed.hiddenVideos)) base.hiddenVideos = parsed.hiddenVideos;
          if (Array.isArray(parsed.externalPaths)) base.externalPaths = parsed.externalPaths;
          if (Array.isArray(parsed.unloadedPaths)) base.unloadedPaths = parsed.unloadedPaths;
          if (parsed.displayNames && typeof parsed.displayNames === 'object') base.displayNames = parsed.displayNames;
          if (typeof parsed.heroDismissed === 'boolean') base.heroDismissed = parsed.heroDismissed;
          if (typeof parsed.panelSplitPct === 'number') base.panelSplitPct = parsed.panelSplitPct;
        }
      }
    } catch (e) {
      if (window.ConsolePanel && window.ConsolePanel.log) window.ConsolePanel.log('[ScoutStore] load error: ' + e);
    }
    _state = base;
    return _state;
  }

  function _save() {
    if (!_state) return;
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(_state));
    } catch (e) {
      if (window.ConsolePanel && window.ConsolePanel.log) window.ConsolePanel.log('[ScoutStore] save error: ' + e);
    }
  }

  window.ScoutStore = {
    get: function () {
      if (!_state) _load();
      return _state;
    },

    save: _save,

    updateSettings: function (patch) {
      var s = this.get();
      for (var k in patch) {
        if (patch.hasOwnProperty(k)) s.settings[k] = patch[k];
      }
      _save();
      return s.settings;
    },

    toggleSelectedDatabase: function (dbPath) {
      var s = this.get();
      var idx = s.selectedDatabases.indexOf(dbPath);
      if (idx === -1) s.selectedDatabases.push(dbPath);
      else s.selectedDatabases.splice(idx, 1);
      _save();
      return idx === -1;
    },

    setSelectedDatabases: function (paths) {
      var s = this.get();
      s.selectedDatabases = Array.isArray(paths) ? paths.slice() : [];
      _save();
    },

    toggleHiddenVideo: function (videoPath) {
      var s = this.get();
      var idx = s.hiddenVideos.indexOf(videoPath);
      if (idx === -1) s.hiddenVideos.push(videoPath);
      else s.hiddenVideos.splice(idx, 1);
      _save();
      return idx === -1;
    },

    isVideoHidden: function (videoPath) {
      return this.get().hiddenVideos.indexOf(videoPath) !== -1;
    },

    setDisplayName: function (dbPath, name) {
      var s = this.get();
      var clean = (name || '').trim();
      if (clean) s.displayNames[dbPath] = clean;
      else delete s.displayNames[dbPath];
      _save();
    },

    getDisplayName: function (db) {
      var s = this.get();
      return (db && db.path && s.displayNames[db.path]) || (db && db.name) || 'Collection';
    },

    addExternalPath: function (dbPath) {
      var s = this.get();
      if (s.externalPaths.indexOf(dbPath) === -1) s.externalPaths.push(dbPath);
      var uIdx = s.unloadedPaths.indexOf(dbPath);
      if (uIdx !== -1) s.unloadedPaths.splice(uIdx, 1);
      _save();
    },

    unloadPath: function (dbPath) {
      var s = this.get();
      if (s.unloadedPaths.indexOf(dbPath) === -1) s.unloadedPaths.push(dbPath);
      var selIdx = s.selectedDatabases.indexOf(dbPath);
      if (selIdx !== -1) s.selectedDatabases.splice(selIdx, 1);
      var extIdx = s.externalPaths.indexOf(dbPath);
      if (extIdx !== -1) s.externalPaths.splice(extIdx, 1);
      _save();
    },

    setHeroDismissed: function (val) {
      var s = this.get();
      s.heroDismissed = !!val;
      _save();
    },

    setPanelSplitPct: function (pct) {
      var s = this.get();
      s.panelSplitPct = Math.max(25, Math.min(75, Number(pct) || 44));
      _save();
    }
  };
})();
