/**
 * Scene Scout CLI & Persistent Daemon Handler
 * Mirrors Desktop AMVerge's src-tauri/src/commands/scene_scout/ (worker.rs + cli.rs)
 */
(function () {
  var _daemon = null;
  var _activeProc = null;
  var _canceled = false;

  // Fallback ffmpeg thumbnail queue (concurrency 2, LRU 300)
  var _thumbCache = {};
  var _thumbCacheKeys = [];
  var _THUMB_CACHE_MAX = 300;
  var _thumbQueue = [];
  var _thumbActive = 0;
  var _THUMB_CONCURRENCY = 2;

  function _log(msg) {
    if (window.ConsolePanel && window.ConsolePanel.log) {
      window.ConsolePanel.log('[Scout] ' + msg);
    }
  }

  function _getCli() {
    if (!window.App || !window.App._resolveCli) return null;
    var cli = window.App._resolveCli();
    if (!cli || !cli.command) return null;
    return {
      command: cli.command,
      prefix: cli.prefix || cli.argsPrefix || []
    };
  }

  function _getRoot() {
    if (window.FileSystem && window.FileSystem.getSceneScoutDir) {
      return window.FileSystem.getSceneScoutDir();
    }
    return '';
  }

  function _buildEnv(device) {
    var env = window.FileSystem && window.FileSystem.getAppProcessEnv
      ? window.FileSystem.getAppProcessEnv()
      : Object.assign({}, process.env);
    delete env.PYTHONHOME;
    env.AMVERGE_CALLER_APP = 'amverge-extension';
    if (device && device !== 'auto') {
      env.AMVERGE_AI_DEVICE = device;
    } else {
      delete env.AMVERGE_AI_DEVICE;
    }
    return env;
  }

  function _killProcTree(proc) {
    if (!proc || !proc.pid) return;
    try {
      if (window.FileSystem && window.FileSystem.isWindows()) {
        window.FileSystem.childProcess.spawn('taskkill', ['/PID', String(proc.pid), '/T', '/F'], {
          windowsHide: true,
          stdio: 'ignore'
        });
      } else {
        proc.kill('SIGTERM');
      }
    } catch (e) {
      _log('Failed to kill process tree: ' + (e && e.message ? e.message : e));
    }
  }

  function _asciiJson(obj) {
    return JSON.stringify(obj).replace(/[\u0080-\uffff]/g, function (ch) {
      return '\\u' + ('0000' + ch.charCodeAt(0).toString(16)).slice(-4);
    });
  }

  function _parseJsonLoose(text) {
    var trimmed = (text || '').trim();
    if (!trimmed) return null;
    try {
      return JSON.parse(trimmed);
    } catch (e) {
      var lines = trimmed.split(/\r?\n/);
      for (var i = lines.length - 1; i >= 0; i--) {
        var line = lines[i].trim();
        if (line.charAt(0) === '{') {
          try { return JSON.parse(line); } catch (e2) {}
        }
      }
      return null;
    }
  }

  function _runCliJson(subArgs, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var cli = _getCli();
      if (!cli) {
        return reject(new Error('AMVerge CLI not found. Check Python / CLI setup in Settings.'));
      }
      var args = cli.prefix.concat(subArgs);
      var env = _buildEnv(opts.device);
      var proc;
      try {
        proc = window.FileSystem.childProcess.spawn(cli.command, args, {
          windowsHide: true,
          env: env
        });
      } catch (e) {
        return reject(e);
      }

      if (opts.trackActive) {
        _activeProc = proc;
        _canceled = false;
      }

      var stdout = '';
      var stderr = '';

      proc.stdout.on('data', function (chunk) {
        stdout += chunk.toString();
      });
      proc.stderr.on('data', function (chunk) {
        var text = chunk.toString();
        stderr += text;
        if (opts.onStderr) opts.onStderr(text);
      });
      proc.on('error', function (err) {
        if (opts.trackActive && _activeProc === proc) _activeProc = null;
        reject(err);
      });
      proc.on('close', function (code) {
        if (opts.trackActive && _activeProc === proc) _activeProc = null;
        if (opts.trackActive && _canceled) {
          return reject(new Error('Canceled.'));
        }
        var parsed = _parseJsonLoose(stdout);
        if (parsed && parsed.error) {
          return reject(new Error(parsed.error));
        }
        if (code !== 0) {
          return reject(new Error((stderr || stdout || ('CLI exited with code ' + code)).trim()));
        }
        resolve(parsed || {});
      });
    });
  }

  function _runCliJsonl(subArgs, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var cli = _getCli();
      if (!cli) {
        return reject(new Error('AMVerge CLI not found. Check Python / CLI setup in Settings.'));
      }
      var args = cli.prefix.concat(subArgs);
      var env = _buildEnv(opts.device);
      var proc;
      try {
        proc = window.FileSystem.childProcess.spawn(cli.command, args, {
          windowsHide: true,
          env: env
        });
      } catch (e) {
        return reject(e);
      }

      _activeProc = proc;
      _canceled = false;

      var buf = '';
      var stderr = '';
      var lastDone = null;
      var lastErr = null;

      function handleLine(line) {
        var t = line.trim();
        if (!t || t.charAt(0) !== '{') return;
        try {
          var obj = JSON.parse(t);
          if (obj.error) {
            lastErr = obj.error;
          } else if (obj.done === true) {
            lastDone = obj;
          } else if (obj.stage && opts.onProgress) {
            opts.onProgress({
              stage: obj.stage,
              done: obj.done || 0,
              total: obj.total || 0,
              video: opts.video || ''
            });
          }
        } catch (e) {}
      }

      proc.stdout.on('data', function (chunk) {
        buf += chunk.toString();
        var idx;
        while ((idx = buf.indexOf('\n')) !== -1) {
          handleLine(buf.slice(0, idx));
          buf = buf.slice(idx + 1);
        }
      });

      proc.stderr.on('data', function (chunk) {
        var text = chunk.toString();
        stderr += text;
        // Parse PROGRESS|<pct>|<msg> emitted during scene detection
        if (opts.onProgress) {
          var lines = text.split(/\r?\n/);
          for (var i = 0; i < lines.length; i++) {
            var m = lines[i].match(/^PROGRESS\|(\d+(?:\.\d+)?)\|/);
            if (m) {
              opts.onProgress({
                stage: 'detecting',
                done: Math.round(parseFloat(m[1])),
                total: 100,
                video: opts.video || ''
              });
            }
          }
        }
      });

      proc.on('error', function (err) {
        if (_activeProc === proc) _activeProc = null;
        reject(err);
      });

      proc.on('close', function (code) {
        if (_activeProc === proc) _activeProc = null;
        if (buf.trim()) handleLine(buf);
        if (_canceled) return reject(new Error('Canceled.'));
        if (lastErr) return reject(new Error(lastErr));
        if (code !== 0) {
          return reject(new Error((stderr || ('CLI exited with code ' + code)).trim()));
        }
        resolve(lastDone || { done: true });
      });
    });
  }

  // --- Persistent Daemon (amverge scout daemon) ---

  function _teardownDaemon(reason, immediate) {
    if (!_daemon) return;
    var d = _daemon;
    _daemon = null;
    var tail = (d.errTail || '').trim();
    var msg = (reason || 'Daemon stopped') + (tail ? (' | ' + tail.slice(-300)) : '');
    var keys = Object.keys(d.pending);
    for (var i = 0; i < keys.length; i++) {
      var p = d.pending[keys[i]];
      if (p && p.reject) p.reject(new Error(msg));
    }
    d.pending = {};
    try {
      if (d.proc && d.proc.stdin && !d.proc.stdin.destroyed) {
        d.proc.stdin.write(_asciiJson({ action: 'shutdown' }) + '\n');
      }
    } catch (e) {
      _log('Daemon shutdown write failed: ' + (e && e.message ? e.message : e));
    }
    if (immediate) {
      _killProcTree(d.proc);
    } else {
      setTimeout(function () {
        if (d.proc && !d.proc.killed) _killProcTree(d.proc);
      }, 2000);
    }
  }

  function _ensureDaemon(device) {
    var root = _getRoot();
    var dev = device || 'auto';
    if (_daemon && _daemon.proc && !_daemon.proc.killed && _daemon.root === root && _daemon.device === dev) {
      return _daemon;
    }
    if (_daemon) {
      _teardownDaemon('Daemon config changed');
    }

    var cli = _getCli();
    if (!cli) return null;

    var args = cli.prefix.concat(['scout', 'daemon', '--idle-seconds', '300']);
    if (root) args.push('--root', root);
    if (dev && dev !== 'auto') args.push('--device', dev);

    var proc;
    try {
      proc = window.FileSystem.childProcess.spawn(cli.command, args, {
        windowsHide: true,
        env: _buildEnv(dev)
      });
    } catch (e) {
      _log('Failed to spawn daemon: ' + e.message);
      return null;
    }

    var state = {
      proc: proc,
      root: root,
      device: dev,
      nextId: 1,
      pending: {},
      lineBuf: '',
      errTail: ''
    };

    if (proc.stdin) {
      proc.stdin.on('error', function (err) {
        _log('Daemon stdin error: ' + (err && err.message ? err.message : err));
        if (_daemon === state) _teardownDaemon('Daemon stdin closed', true);
      });
    }

    proc.stdout.on('data', function (chunk) {
      state.lineBuf += chunk.toString();
      var idx;
      while ((idx = state.lineBuf.indexOf('\n')) !== -1) {
        var line = state.lineBuf.slice(0, idx).trim();
        state.lineBuf = state.lineBuf.slice(idx + 1);
        if (!line || line.charAt(0) !== '{') continue;
        try {
          var msg = JSON.parse(line);
          var req = msg.id != null ? state.pending[msg.id] : null;
          if (!req) continue;
          if (msg.status === 'progress') {
            if (req.onProgress) {
              req.onProgress({
                stage: msg.stage || 'embedding',
                done: msg.done || 0,
                total: msg.total || 0,
                video: req.video || ''
              });
            }
          } else if (msg.status === 'ok') {
            delete state.pending[msg.id];
            req.resolve(msg);
          } else if (msg.status === 'error') {
            delete state.pending[msg.id];
            req.reject(new Error(msg.error || 'Scene Scout daemon error'));
          }
        } catch (e) {
          _log('Daemon JSON parse error: ' + (e && e.message ? e.message : e));
        }
      }
    });

    proc.stderr.on('data', function (chunk) {
      var text = chunk.toString();
      state.errTail = (state.errTail + text).slice(-3000);
      // Forward PROGRESS|<pct>| lines to any active add request
      var lines = text.split(/\r?\n/);
      for (var i = 0; i < lines.length; i++) {
        var m = lines[i].match(/^PROGRESS\|(\d+(?:\.\d+)?)\|/);
        if (m) {
          var pKeys = Object.keys(state.pending);
          for (var j = 0; j < pKeys.length; j++) {
            var r = state.pending[pKeys[j]];
            if (r && r.onProgress) {
              r.onProgress({
                stage: 'detecting',
                done: Math.round(parseFloat(m[1])),
                total: 100,
                video: r.video || ''
              });
            }
          }
        }
      }
    });

    proc.on('error', function (err) {
      if (_daemon === state) _teardownDaemon(err.message, true);
    });
    proc.on('close', function () {
      if (_daemon === state) _teardownDaemon('Daemon exited', true);
    });

    _daemon = state;
    return state;
  }

  function _daemonRequest(payload, opts) {
    opts = opts || {};
    return new Promise(function (resolve, reject) {
      var d = _ensureDaemon(opts.device);
      if (!d || !d.proc || !d.proc.stdin || d.proc.stdin.destroyed) {
        return reject(new Error('DAEMON_UNAVAILABLE'));
      }
      var id = d.nextId++;
      payload.id = id;
      d.pending[id] = {
        resolve: resolve,
        reject: reject,
        onProgress: opts.onProgress || null,
        video: opts.video || ''
      };
      try {
        d.proc.stdin.write(_asciiJson(payload) + '\n');
      } catch (e) {
        delete d.pending[id];
        reject(new Error('DAEMON_UNAVAILABLE'));
      }
    });
  }

  // --- Helpers ---

  function _withRoot(args) {
    var root = _getRoot();
    if (root) args.push('--root', root);
    args.push('--json');
    return args;
  }

  function _probeDurationMs(videoPath) {
    return new Promise(function (resolve, reject) {
      var ffprobe = (window.FileSystem && window.FileSystem.findFfprobe && window.FileSystem.findFfprobe()) || 'ffprobe';
      var args = ['-v', 'error', '-show_entries', 'format=duration', '-of', 'default=noprint_wrappers=1:nokey=1', videoPath];
      try {
        window.FileSystem.childProcess.execFile(ffprobe, args, { windowsHide: true }, function (err, stdout) {
          if (err) return reject(err);
          var sec = parseFloat((stdout || '').trim());
          if (!isFinite(sec) || sec <= 0) return reject(new Error('Could not probe video duration'));
          resolve(Math.round(sec * 1000));
        });
      } catch (e) {
        reject(e);
      }
    });
  }

  function _drainThumbQueue() {
    while (_thumbActive < _THUMB_CONCURRENCY && _thumbQueue.length > 0) {
      var job = _thumbQueue.shift();
      _runThumbJob(job);
    }
  }

  function _runThumbJob(job) {
    _thumbActive++;
    var ffmpeg = (window.FileSystem && window.FileSystem.findFfmpeg && window.FileSystem.findFfmpeg()) || 'ffmpeg';
    var args = [
      '-y', '-ss', String(Math.max(0, job.startSec || 0)),
      '-i', job.videoPath,
      '-frames:v', '1', '-an',
      '-vf', 'scale=-2:240:flags=fast_bilinear',
      '-f', 'image2', '-c:v', 'mjpeg', '-q:v', '5',
      'pipe:1'
    ];
    try {
      var proc = window.FileSystem.childProcess.spawn(ffmpeg, args, { windowsHide: true });
      var chunks = [];
      proc.stdout.on('data', function (c) { chunks.push(c); });
      proc.on('error', function () {
        _thumbActive--;
        job.resolve(null);
        _drainThumbQueue();
      });
      proc.on('close', function (code) {
        _thumbActive--;
        if (code === 0 && chunks.length > 0) {
          var b64 = Buffer.concat(chunks).toString('base64');
          var dataUrl = 'data:image/jpeg;base64,' + b64;
          _thumbCache[job.key] = dataUrl;
          _thumbCacheKeys.push(job.key);
          if (_thumbCacheKeys.length > _THUMB_CACHE_MAX) {
            var evict = _thumbCacheKeys.shift();
            delete _thumbCache[evict];
          }
          job.resolve(dataUrl);
        } else {
          job.resolve(null);
        }
        _drainThumbQueue();
      });
    } catch (e) {
      _thumbActive--;
      job.resolve(null);
      _drainThumbQueue();
    }
  }

  function _cleanupAll() {
    _teardownDaemon('Panel closing', true);
    if (_activeProc) {
      _killProcTree(_activeProc);
      _activeProc = null;
    }
  }

  window.addEventListener('beforeunload', _cleanupAll);
  try {
    if (typeof CSInterface !== 'undefined') {
      var _csCleanup = new CSInterface();
      _csCleanup.addEventListener('com.adobe.csxs.events.ExtensionUnload', _cleanupAll);
    }
  } catch (e) {
    _log('ExtensionUnload listener setup skipped: ' + (e && e.message ? e.message : e));
  }

  window.ScoutHandler = {
    getRoot: _getRoot,

    checkPackInstalled: function (kind) {
      var mods = kind === 'ml'
        ? ['torch', 'transnetv2_pytorch']
        : ['torch', 'transformers', 'PIL', 'cv2'];
      var py = window.App && window.App._resolvePython ? window.App._resolvePython() : null;
      if (!py || !window.AmvergeRuntime || !window.AmvergeRuntime._ask) {
        return Promise.resolve(false);
      }
      var expr = mods.map(function (m) { return 'import ' + m; }).join('; ');
      return new Promise(function (resolve) {
        window.AmvergeRuntime._ask(py, ['-c', expr + '; print("OK")'], function (err, out) {
          resolve(!err && String(out || '').indexOf('OK') !== -1);
        });
      });
    },

    listGpuDevices: function () {
      return _runCliJson(['gpu', '--json']).catch(function () {
        return { devices: [] };
      });
    },

    status: function () {
      return _runCliJson(_withRoot(['scout', 'status']));
    },

    listDatabases: function () {
      return _runCliJson(_withRoot(['scout', 'databases'])).then(function (r) {
        return r.databases || [];
      });
    },

    databaseInfo: function (dbPath) {
      return _runCliJson(_withRoot(['scout', 'info', dbPath])).then(function (r) {
        return r.database || null;
      });
    },

    createDatabase: function (name) {
      return _runCliJson(_withRoot(['scout', 'create', name])).then(function (r) {
        return r.database || null;
      });
    },

    deleteDatabase: function (nameOrPath) {
      return _runCliJson(_withRoot(['scout', 'delete', nameOrPath]));
    },

    openDatabase: function (dbPath) {
      return _runCliJson(_withRoot(['scout', 'open', dbPath])).then(function (r) {
        return r.database || null;
      });
    },

    upgradeDatabase: function (dbPath, backup) {
      var args = ['scout', 'upgrade', dbPath, backup === false ? '--no-backup' : '--backup', '--yes'];
      return _runCliJson(_withRoot(args));
    },

    listVideos: function (dbPath) {
      return _runCliJson(_withRoot(['scout', 'videos', dbPath])).then(function (r) {
        return r.videos || [];
      });
    },

    deleteVideo: function (dbPath, videoId) {
      return _runCliJson(_withRoot(['scout', 'delete-video', dbPath, '--id', String(videoId)]));
    },

    relinkDatabase: function (dbPath, searchDirs, verifyHash) {
      var args = ['scout', 'relink', dbPath].concat(searchDirs || []);
      if (verifyHash === false) args.push('--no-verify-hash');
      return _runCliJson(_withRoot(args));
    },

    generateThumbnails: function (dbPath, opts) {
      opts = opts || {};
      var args = ['scout', 'generate-thumbnails', '--db', dbPath];
      if (opts.missingOnly !== false) args.push('--missing-only');
      return _runCliJsonl(_withRoot(args), { onProgress: opts.onProgress });
    },

    search: function (params) {
      params = params || {};
      var device = params.device || 'auto';
      var hideSimilar = params.hideSimilar !== false;
      var payload = {
        action: 'search',
        query: params.query || '',
        databases: params.databases || [],
        exclude_videos: params.excludeVideos || [],
        top_k: params.topK || 24,
        threshold: params.threshold != null ? params.threshold : -1.0,
        include_thumbnails: params.includeThumbnails !== false,
        skip_edges_ms: params.skipEdgesMs || 0,
        hide_similar: hideSimilar,
        device: device === 'auto' ? null : device
      };
      if (params.image) payload.image = params.image;
      if (params.textWeight != null) payload.text_weight = params.textWeight;
      if (params.videos && params.videos.length) payload.videos = params.videos;
      if (params.similarThreshold != null) payload.similar_threshold = params.similarThreshold;
      if (params.flowFrom) {
        payload.flow_from = {
          path: params.flowFrom.path,
          start_ms: params.flowFrom.startMs != null ? params.flowFrom.startMs : null,
          end_ms: params.flowFrom.endMs != null ? params.flowFrom.endMs : null
        };
      }

      return _daemonRequest(payload, { device: device, onProgress: params.onProgress }).then(function (res) {
        return { results: res.results || [], flow: res.flow || null };
      }).catch(function (err) {
        if (err && err.message !== 'DAEMON_UNAVAILABLE') {
          _log('Daemon search error, falling back to CLI: ' + err.message);
        }
        var args = ['scout', 'search'];
        if (params.query) args.push(params.query);
        (params.databases || []).forEach(function (d) { args.push('--db', d); });
        (params.videos || []).forEach(function (v) { args.push('--video', v); });
        (params.excludeVideos || []).forEach(function (v) { args.push('--exclude-video', v); });
        if (params.image) args.push('--image', params.image);
        if (params.textWeight != null) args.push('--text-weight', String(params.textWeight));
        args.push('--top-k', String(params.topK || 24));
        if (params.threshold != null && params.threshold >= 0) args.push('--threshold', String(params.threshold));
        if (params.includeThumbnails === false) args.push('--no-thumbnails');
        if (params.skipEdgesMs) args.push('--skip-edges-ms', String(params.skipEdgesMs));
        if (hideSimilar) args.push('--hide-similar');
        if (device && device !== 'auto') args.push('--device', device);
        if (params.flowFrom) {
          args.push('--flow-from', params.flowFrom.path);
          if (params.flowFrom.startMs != null) args.push('--flow-start-ms', String(params.flowFrom.startMs));
          if (params.flowFrom.endMs != null) args.push('--flow-end-ms', String(params.flowFrom.endMs));
        }
        return _runCliJson(_withRoot(args), { device: device }).then(function (res) {
          return { results: res.results || [], flow: res.flow || null };
        });
      });
    },

    addVideo: function (params) {
      params = params || {};
      var device = params.device || 'auto';
      var detector = params.detector || 'keyframe_detection';
      var quality = params.quality || 'balanced';
      var videoPath = params.videoPath;
      var dbPath = params.database;

      var prepareScenes = params.scenes
        ? Promise.resolve(params.scenes)
        : (detector === 'single_scene'
          ? _probeDurationMs(videoPath).then(function (durMs) { return [[0, durMs]]; })
          : Promise.resolve(null));

      return prepareScenes.then(function (scenes) {
        var payload = {
          action: 'add',
          video: videoPath,
          database: dbPath,
          detector: detector === 'single_scene' ? 'keyframe_detection' : detector,
          indexing_quality: quality,
          device: device === 'auto' ? null : device
        };
        if (scenes) payload.scenes = scenes;
        if (params.mergeShort) payload.merge_short = true;
        if (params.append) payload.append = true;
        if (params.sourceFolder) payload.source_folder = params.sourceFolder;

        return _daemonRequest(payload, {
          device: device,
          onProgress: params.onProgress,
          video: videoPath
        }).catch(function (err) {
          if (err && err.message === 'Canceled.') throw err;
          // Fallback to one-shot CLI
          var args = ['scout', 'add', videoPath, '--db', dbPath, '--quality', quality];
          if (detector !== 'single_scene') {
            args.push('--detector', detector);
          }
          if (device && device !== 'auto') args.push('--device', device);
          if (params.mergeShort) args.push('--merge-short');
          if (params.append) args.push('--append');
          if (params.sourceFolder) args.push('--source-folder', params.sourceFolder);

          var tmpFile = null;
          if (scenes && window.FileSystem && window.FileSystem.fs && window.FileSystem.os) {
            tmpFile = window.FileSystem.path.join(window.FileSystem.os.tmpdir(), 'amverge_scout_scenes_' + Date.now() + '.json');
            window.FileSystem.fs.writeFileSync(tmpFile, JSON.stringify(scenes), 'utf8');
            args.push('--scenes-json', tmpFile);
          }

          function cleanupTmp() {
            if (tmpFile) {
              try { window.FileSystem.fs.unlinkSync(tmpFile); } catch (e) {
                _log('Failed to remove temp scenes file: ' + (e && e.message ? e.message : e));
              }
            }
          }
          return _runCliJsonl(_withRoot(args), {
            device: device,
            onProgress: params.onProgress,
            video: videoPath
          }).then(function (res) {
            cleanupTmp();
            return res;
          }, function (err2) {
            cleanupTmp();
            throw err2;
          });
        });
      });
    },

    unloadModel: function () {
      _teardownDaemon('Unloaded by user');
      return Promise.resolve();
    },

    abort: function () {
      _canceled = true;
      if (_activeProc) {
        _killProcTree(_activeProc);
        _activeProc = null;
      }
      if (_daemon) {
        _teardownDaemon('Canceled.');
      }
    },

    extractThumbnailMemory: function (videoPath, startSec) {
      var key = videoPath + '|' + Math.round((startSec || 0) * 10);
      if (_thumbCache[key]) return Promise.resolve(_thumbCache[key]);
      return new Promise(function (resolve) {
        _thumbQueue.push({ key: key, videoPath: videoPath, startSec: startSec, resolve: resolve });
        _drainThumbQueue();
      });
    }
  };
})();
