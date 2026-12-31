
(function () {
    'use strict';

    if (window.kinotrek_posters_loaded) return;
    window.kinotrek_posters_loaded = true;

    var VERSION = '1.0.1';

    var DEFAULT_PROXY = 'https://zona-posters.lisiyvirus.workers.dev';

    var LS_ENABLED = 'kinotrek_posters_enabled';
    var LS_PROXY = 'kinotrek_posters_proxy';
    var LS_PING = 'kinotrek_posters_ping';

    var PING_TTL = 24 * 60 * 60 * 1000;
    var INDEX_MAX = 6000;
    var FAIL_TTL = 6 * 60 * 60 * 1000;

    var index = {};
    var indexCount = 0;
    var failed = {}; // файл постера -> время последней ошибки загрузки

    var proxyOk = null; // null = ещё не знаем (считаем доступным), true/false

    /* -------------------------------------------------------------- */
    /*  Настройки / окружение                                         */
    /* -------------------------------------------------------------- */

    function storageGet(name, def) {
        try { return Lampa.Storage.get(name, def); } catch (e) { return def; }
    }

    function storageSet(name, value) {
        try { Lampa.Storage.set(name, value); } catch (e) {}
    }

    function enabled() {
        var v = storageGet(LS_ENABLED, true);
        return v !== false && v !== 'false' && v !== 0 && v !== '0';
    }

    function proxyBase() {
        var p = String(storageGet(LS_PROXY, DEFAULT_PROXY) || '').trim();
        p = p.replace(/\/+$/, '');
        if (p && !/^https?:\/\//i.test(p)) p = 'https://' + p;
        return p;
    }

    /* -------------------------------------------------------------- */
    /*  Индекс карточек: файл постера TMDB -> метаданные тайтла         */
    /* -------------------------------------------------------------- */

    function baseName(path) {
        if (!path) return '';
        var s = String(path).split('?')[0];
        s = s.replace(/^\/+/, '');
        return s;
    }

    function yearOf(o) {
        var d = o.release_date || o.first_air_date || '';
        var m = String(d).match(/^(\d{4})/);
        return m ? parseInt(m[1], 10) : 0;
    }

    function mediaKind(o) {
        if (o.media_type === 'tv' || o.media_type === 'movie') return o.media_type;
        if (!o.poster_path && !o.backdrop_path) return '';
        if ('first_air_date' in o) return 'tv';
        if ('release_date' in o) return 'movie';
        if ('title' in o && ('original_title' in o || 'genre_ids' in o || 'video' in o)) return 'movie';
        if ('name' in o && ('original_name' in o || 'origin_country' in o)) return 'tv';
        return '';
    }

    function putIndex(file, meta) {
        if (!file) return;
        if (!index[file]) indexCount++;
        index[file] = meta;
        if (indexCount > INDEX_MAX) {
            var keys = Object.keys(index);
            for (var i = 0; i < 1500 && i < keys.length; i++) {
                delete index[keys[i]];
                indexCount--;
            }
        }
    }

    function indexItem(o) {
        if (!o || typeof o !== 'object') return;

        if (o.season_number !== undefined || o.episode_number !== undefined) return;

        var kind = mediaKind(o);
        if (!kind) return;

        var title, original;
        if (kind === 'tv') {
            title = String(o.name || o.original_name || '').trim();
            original = String(o.original_name || '').trim();
        } else {
            title = String(o.title || o.original_title || o.name || '').trim();
            original = String(o.original_title || '').trim();
        }

        if (!title && !original) return;

        var meta = {
            t: title,
            o: original !== title ? original : '',
            y: yearOf(o),
            k: kind,
            ts: Date.now()
        };

        var poster = baseName(o.poster_path);
        var backdrop = baseName(o.backdrop_path);

        if (poster) {
            putIndex(poster, {
                t: meta.t, o: meta.o, y: meta.y, k: meta.k, kind: 'poster', ts: meta.ts
            });
        }
        if (backdrop) {
            putIndex(backdrop, {
                t: meta.t, o: meta.o, y: meta.y, k: meta.k, kind: 'backdrop', ts: meta.ts
            });
        }
    }

    function walk(node, depth, budget) {
        if (!node || typeof node !== 'object' || depth > 7 || budget.n > 6000) return;

        if (Array.isArray(node)) {
            for (var i = 0; i < node.length; i++) {
                budget.n++;
                walk(node[i], depth + 1, budget);
            }
            return;
        }

        budget.n++;
        indexItem(node);

        for (var key in node) {
            if (!Object.prototype.hasOwnProperty.call(node, key)) continue;
            var v = node[key];
            if (v && typeof v === 'object') walk(v, depth + 1, budget);
        }
    }

    function indexData(data) {
        try {
            if (!data || typeof data !== 'object') return;
            walk(data, 0, { n: 0 });
        } catch (e) {}
    }

    /* -------------------------------------------------------------- */
    /*  Разбор пути картинки TMDB: "t/p/w500/abc.jpg"                   */
    /* -------------------------------------------------------------- */

    function parseTmdbPath(url) {
        var s = String(url || '').trim();
        if (!s) return null;
        var m = s.match(/(?:^|\/)t\/p\/([^\/]+)\/+([^?]+?)(?:\?.*)?$/);
        if (!m) return null;
        return { size: m[1], file: m[2].replace(/^\/+/, '') };
    }

    /* -------------------------------------------------------------- */
    /*  Проверка воркера                                              */
    /* -------------------------------------------------------------- */

    function storedPing() {
        try {
            var s = Lampa.Storage.get(LS_PING, null);
            if (s && typeof s === 'object' && s.proxy === proxyBase() && (Date.now() - s.t) < PING_TTL) {
                return s.ok === true;
            }
        } catch (e) {}
        return null;
    }

    function ping(done) {
        var proxy = proxyBase();

        if (!proxy) {
            proxyOk = false;
            if (done) done(false);
            return;
        }

        var finished = false;

        function finish(ok) {
            if (finished) return;
            finished = true;
            proxyOk = !!ok;
            try {
                Lampa.Storage.set(LS_PING, { proxy: proxy, ok: !!ok, t: Date.now() });
            } catch (e) {}
            if (done) done(!!ok);
            if (ok) redraw();
        }

        try {
            var xhr = new XMLHttpRequest();
            xhr.open('GET', proxy + '/kt/ping?_=' + Date.now(), true);
            xhr.timeout = 6000;
            xhr.onload = function () {
                if (xhr.status !== 200) return finish(false);
                try {
                    var j = JSON.parse(xhr.responseText);
                    finish(j && j.ok === true);
                } catch (e) {
                    finish(false);
                }
            };
            xhr.onerror = function () { finish(false); };
            xhr.ontimeout = function () { finish(false); };
            xhr.send();
        } catch (e) {
            finish(false);
        }
    }

    /* -------------------------------------------------------------- */
    /*  Подмена TMDB.image                                            */
    /* -------------------------------------------------------------- */

    function buildKinotrekUrl(parsed, meta, fallbackUrl) {
        var proxy = proxyBase();
        if (!proxy || !meta) return '';

        return proxy + '/kt/poster'
            + '?p=' + encodeURIComponent(parsed.file)
            + '&t=' + encodeURIComponent(meta.t || '')
            + '&o=' + encodeURIComponent(meta.o || '')
            + '&y=' + encodeURIComponent(meta.y || 0)
            + '&k=' + encodeURIComponent(meta.k || 'movie')
            + '&kind=' + encodeURIComponent(meta.kind || 'poster')
            + '&s=' + encodeURIComponent(parsed.size || '')
            + '&v=' + encodeURIComponent(VERSION)
            + '&fb=' + encodeURIComponent(fallbackUrl || '');
    }

    function installImageHook() {
        if (!Lampa.TMDB) return false;

        var prevImage = Lampa.TMDB.image;

        function ourImage(url) {
            try {
                if (!enabled() || proxyOk === false) return prevImage(url);

                var parsed = parseTmdbPath(url);
                if (!parsed) return prevImage(url);

                var meta = index[parsed.file];
                if (!meta) return prevImage(url);

                // TorrentKino отдаёт только постеры — бэкдропы идут дальше по цепочке
                if (meta.kind !== 'poster') return prevImage(url);

                // этот постер уже не загрузился через воркер — сразу отдаём запасной
                if (isFailed(parsed.file)) return prevImage(url);

                var fb = prevImage(url);
                var kt = buildKinotrekUrl(parsed, meta, fb);

                return kt || fb;
            } catch (e) {
                return prevImage(url);
            }
        }

        try {
            Object.defineProperty(Lampa.TMDB, 'image', {
                configurable: true,
                enumerable: true,
                get: function () { return ourImage; },
                set: function (fn) {
                    if (typeof fn === 'function') prevImage = fn;
                }
            });
        } catch (e) {
            var original = Lampa.TMDB.image;
            Lampa.TMDB.image = function (url) {
                return ourImageWith(original, url);
            };
        }

        function ourImageWith(original, url) {
            try {
                if (!enabled() || proxyOk === false) return original(url);
                var parsed = parseTmdbPath(url);
                if (!parsed) return original(url);
                var meta = index[parsed.file];
                if (!meta) return original(url);
                if (meta.kind !== 'poster') return original(url);
                if (isFailed(parsed.file)) return original(url);
                var fb = original(url);
                return buildKinotrekUrl(parsed, meta, fb) || fb;
            } catch (e) {
                return original(url);
            }
        }

        return true;
    }

    /* -------------------------------------------------------------- */
    /*  Перерисовка уже отрисованных картинок                         */
    /* -------------------------------------------------------------- */

    function swapFromWorkerUrl(src) {
        var m = String(src || '').match(/[?&]fb=([^&]+)/);
        if (!m) return '';
        try {
            var fb = decodeURIComponent(m[1]);
            return /^https?:\/\//i.test(fb) ? fb : '';
        } catch (e) {
            return '';
        }
    }

    function redraw() {
        try {
            var jq = window.jQuery || window.$;
            if (!jq) return;

            jq('img').each(function () {
                var src = this.src || '';
                if (!src) return;

                if (src.indexOf('/kt/poster?') >= 0) {
                    if (proxyOk === false) {
                        var fb = swapFromWorkerUrl(src);
                        if (fb && this.src !== fb) this.src = fb;
                    }
                    return;
                }

                if (proxyOk === true || proxyOk === null) {
                    var p = parseTmdbPath(src);
                    if (p) {
                        var fresh = Lampa.TMDB.image('t/p/' + p.size + '/' + p.file);
                        if (fresh && fresh !== src) this.src = fresh;
                    }
                }
            });

            jq('[style*="background-image"]').each(function () {
                var st = this.style && this.style.backgroundImage;
                if (!st) return;

                var m = st.match(/url\(["']?([^"')]+)["']?\)/);
                if (!m) return;

                var src = m[1];

                if (src.indexOf('/kt/poster?') >= 0) {
                    if (proxyOk === false) {
                        var fb = swapFromWorkerUrl(src);
                        if (fb) this.style.backgroundImage = 'url("' + fb + '")';
                    }
                    return;
                }

                var p = parseTmdbPath(src);
                if (p) {
                    var fresh = Lampa.TMDB.image('t/p/' + p.size + '/' + p.file);
                    if (fresh && fresh !== src) this.style.backgroundImage = 'url("' + fresh + '")';
                }
            });
        } catch (e) {}
    }

    /* -------------------------------------------------------------- */
    /*  Ошибки загрузки картинок: imgr1 -> imgw1, воркер -> fb         */
    /* -------------------------------------------------------------- */

    function failedFileFromUrl(src) {
        var m = String(src || '').match(/[?&]p=([^&]+)/);
        if (!m) return '';
        try { return decodeURIComponent(m[1]); } catch (e) { return ''; }
    }

    function markFailed(file) {
        if (!file) return;
        failed[file] = Date.now();
        var keys = Object.keys(failed);
        if (keys.length > 3000) {
            for (var i = 0; i < 1000; i++) delete failed[keys[i]];
        }
    }

    function isFailed(file) {
        var t = failed[file];
        if (!t) return false;
        if (Date.now() - t > FAIL_TTL) {
            delete failed[file];
            return false;
        }
        return true;
    }

    function onImageError(e) {
        var el = e.target;
        if (!el || el.tagName !== 'IMG') return;

        var src = el.src || '';

        if (src.indexOf('imgr1.imgzona.video') >= 0) {
            if (el.getAttribute('data-kinotrek-alt') !== '1') {
                el.setAttribute('data-kinotrek-alt', '1');
                el.src = src.replace('imgr1.imgzona.video', 'imgw1.imgzona.video');
            }
            return;
        }

        if (src.indexOf('/kt/poster?') >= 0) {
            markFailed(failedFileFromUrl(src));
            var fb = swapFromWorkerUrl(src);
            if (fb && el.src !== fb) {
                el.setAttribute('data-kinotrek-fb', '1');
                el.src = fb;
            }
        }
    }

    if (document && document.addEventListener) {
        document.addEventListener('error', onImageError, true);
    }

    /* -------------------------------------------------------------- */
    /*  Хук Lampa.Utils.addSource                                     */
    /* -------------------------------------------------------------- */

    function installAddSourceHook() {
        try {
            if (!Lampa.Utils || typeof Lampa.Utils.addSource !== 'function') return false;
            if (Lampa.Utils.addSource.__kinotrekPosters) return true;

            var prev = Lampa.Utils.addSource;

            var wrapped = function (data, source) {
                try {
                    if (enabled()) indexData(data);
                } catch (e) {}
                return prev.apply(this, arguments);
            };

            wrapped.__kinotrekPosters = true;
            Lampa.Utils.addSource = wrapped;
            return true;
        } catch (e) {
            return false;
        }
    }

    /* -------------------------------------------------------------- */
    /*  Настройки плагина                                             */
    /* -------------------------------------------------------------- */

    function installSettings() {
        if (!Lampa.SettingsApi) return;

        try {
            Lampa.SettingsApi.addComponent({
                component: 'kinotrek_posters',
                name: 'Постеры Кинотрека',
                icon: '<svg height="36" viewBox="0 0 36 36" fill="none" xmlns="http://www.w3.org/2000/svg"><rect x="3" y="4" width="22" height="28" rx="3" stroke="white" stroke-width="3"/><path d="M7 26l5-7 4 5 3-4 5 6" stroke="white" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"/><circle cx="27" cy="11" r="6" fill="#1d1f20" stroke="white" stroke-width="3"/><path d="M25 11l2 2 3-4" stroke="white" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"/></svg>'
            });

            Lampa.SettingsApi.addParam({
                component: 'kinotrek_posters',
                param: { name: LS_ENABLED, type: 'trigger', default: true },
                field: {
                    name: 'Постеры из TorrentKino (как в Кинотреке)',
                    description: 'Брать постеры из каталога TorrentKino (torrentkino.org), как в приложении Кинотрек. Бэкдропы и промахи уходят дальше по цепочке (Zona Posters / зеркала TMDB)'
                },
                onChange: function () {
                    redraw();
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'kinotrek_posters',
                param: { name: LS_PROXY, type: 'input', values: '', placeholder: DEFAULT_PROXY, default: DEFAULT_PROXY },
                field: {
                    name: 'Адрес воркера',
                    description: 'Адрес Cloudflare Worker с кодом zona_poster_worker.js (маршруты /kt/*). По умолчанию https://zona-posters.lisiyvirus.workers.dev'
                },
                onChange: function () {
                    proxyOk = null;
                    ping(function () {});
                    setTimeout(redraw, 150);
                }
            });

            Lampa.SettingsApi.addParam({
                component: 'kinotrek_posters',
                param: { name: 'kinotrek_posters_check', type: 'button' },
                field: {
                    name: 'Проверить воркер',
                    description: 'Проверить, что воркер с постерами Кинотрека доступен'
                },
                onChange: function () {
                    ping(function (ok) {
                        if (Lampa.Noty) {
                            Lampa.Noty.show(ok
                                ? 'Kinotrek Posters: воркер доступен'
                                : 'Kinotrek Posters: воркер недоступен, постеры идут с зеркал TMDB');
                        }
                    });
                }
            });

            if (Lampa.Settings && Lampa.Settings.listener) {
                Lampa.Settings.listener.follow('open', function (e) {
                    if (e.name === 'kinotrek_posters') ping(function () {});
                });
            }
        } catch (e) {}
    }

    /* -------------------------------------------------------------- */
    /*  Запуск                                                        */
    /* -------------------------------------------------------------- */

    var stored = storedPing();
    proxyOk = stored; // null => оптимистично считаем доступным

    installImageHook();
    installAddSourceHook();
    installSettings();

    setTimeout(function () {
        ping(function () {});
    }, 1500);

    window.KinotrekPosters = {
        version: VERSION,
        index: index,
        redraw: redraw,
        ping: ping,
        proxy: proxyBase
    };

    console.log('Kinotrek-Posters', VERSION, 'started');
})();
