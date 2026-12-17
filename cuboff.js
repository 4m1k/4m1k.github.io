(function () {
    'use strict';

    if (window.__cuboff_fixed_loaded__) return;
    window.__cuboff_fixed_loaded__ = true;

    var VERSION = '2.1.0';
    var AD_API = /\/api\/ad\/get\//i;
    var EMPTY_ADS = '{"ad":[]}';
    var EMPTY_ADS_URL = 'data:application/json,' + encodeURIComponent(EMPTY_ADS);
    var END_EVENTS = {
        start: 1,
        ready: 1,
        canplay: 1,
        play: 1,
        playing: 1,
        external: 1,
        destroy: 1,
        error: 1
    };
    var NAV_EVENTS = {
        start: 1,
        ready: 1,
        playing: 1
    };
    var KEEP_CONTROLLERS = {
        select: 1,
        modal: 1,
        settings: 1,
        keyboard: 1,
        input: 1
    };
    var playerTries = 0;
    var appReadyDone = false;

    function has(obj, key) {
        return Object.prototype.hasOwnProperty.call(obj, key);
    }

    function cleanAdFields(data) {
        if (!data || typeof data !== 'object') return data;

        delete data.vast_url;
        delete data.vast_msg;
        delete data.vast_banner;
        delete data.vast;

        for (var key in data) {
            if (!has(data, key)) continue;

            if (key.indexOf('vast_') === 0) {
                delete data[key];
            }
        }

        return data;
    }

    function installNetworkBlocker() {
        if (!window.__cuboff_xhr_patched__ && window.XMLHttpRequest) {
            window.__cuboff_xhr_patched__ = true;

            var xhrProto = XMLHttpRequest.prototype;
            var nativeOpen = xhrProto.open;
            var nativeSend = xhrProto.send;
            var nativeSetHeader = xhrProto.setRequestHeader;
            var nativeGetHeader = xhrProto.getResponseHeader;
            var nativeGetAllHeaders = xhrProto.getAllResponseHeaders;
            var nativeAbort = xhrProto.abort;

            function defineXhrProp(xhr, name, value) {
                Object.defineProperty(xhr, name, {
                    value: value,
                    configurable: true,
                    writable: true
                });
            }

            function emitXhrEvent(xhr, type) {
                var handler = xhr['on' + type];
                if (typeof handler === 'function') {
                    try {
                        handler.call(xhr, { type: type, target: xhr, currentTarget: xhr });
                    } catch (e) {}
                }

                if (typeof xhr.dispatchEvent === 'function' && window.Event) {
                    try {
                        xhr.dispatchEvent(new Event(type));
                    } catch (e) {}
                }
            }

            xhrProto.open = function (method, url) {
                var address = String(url || '');

                if (AD_API.test(address)) {
                    try {
                        defineXhrProp(this, 'readyState', 1);
                        defineXhrProp(this, 'status', 0);
                        defineXhrProp(this, 'statusText', '');
                        defineXhrProp(this, 'responseURL', address);
                        this.__cuboff_ad_xhr = true;
                        this.__cuboff_aborted = false;
                        return;
                    } catch (e) {
                        var args = Array.prototype.slice.call(arguments);
                        args[1] = EMPTY_ADS_URL;
                        return nativeOpen.apply(this, args);
                    }
                }

                this.__cuboff_ad_xhr = false;
                return nativeOpen.apply(this, arguments);
            };

            xhrProto.setRequestHeader = function () {
                if (this.__cuboff_ad_xhr) return;
                return nativeSetHeader.apply(this, arguments);
            };

            xhrProto.getResponseHeader = function (name) {
                if (this.__cuboff_ad_xhr) {
                    return String(name || '').toLowerCase() === 'content-type' ? 'application/json' : null;
                }
                return nativeGetHeader.apply(this, arguments);
            };

            xhrProto.getAllResponseHeaders = function () {
                if (this.__cuboff_ad_xhr) {
                    return 'content-type: application/json\r\n';
                }
                return nativeGetAllHeaders.apply(this, arguments);
            };

            xhrProto.abort = function () {
                if (this.__cuboff_ad_xhr) {
                    this.__cuboff_aborted = true;
                    return;
                }
                return nativeAbort.apply(this, arguments);
            };

            xhrProto.send = function () {
                if (!this.__cuboff_ad_xhr) {
                    return nativeSend.apply(this, arguments);
                }

                var xhr = this;
                xhr.__cuboff_aborted = false;

                setTimeout(function () {
                    if (xhr.__cuboff_aborted) return;

                    var body = xhr.responseType === 'json' ? { ad: [] } : EMPTY_ADS;

                    try {
                        defineXhrProp(xhr, 'readyState', 4);
                        defineXhrProp(xhr, 'status', 200);
                        defineXhrProp(xhr, 'statusText', 'OK');
                        defineXhrProp(xhr, 'responseText', EMPTY_ADS);
                        defineXhrProp(xhr, 'response', body);
                    } catch (e) {}

                    emitXhrEvent(xhr, 'readystatechange');
                    emitXhrEvent(xhr, 'load');
                    emitXhrEvent(xhr, 'loadend');
                }, 0);
            };
        }

        if (window.jQuery && jQuery.ajaxTransport && !window.__cuboff_jquery_patched__) {
            window.__cuboff_jquery_patched__ = true;

            jQuery.ajaxTransport('+json', function (options) {
                var url = String((options && options.url) || '');

                if (!AD_API.test(url)) return;

                return {
                    send: function (headers, complete) {
                        complete(200, 'OK', { json: { ad: [] } });
                    },
                    abort: function () {}
                };
            });
        }

        if (window.fetch && !window.__cuboff_fetch_patched__) {
            window.__cuboff_fetch_patched__ = true;

            var nativeFetch = window.fetch;

            window.fetch = function (input, init) {
                var url = typeof input === 'string' ? input : (input && input.url) || '';

                if (AD_API.test(String(url))) {
                    if (window.Response) {
                        return Promise.resolve(new Response(EMPTY_ADS, {
                            status: 200,
                            headers: { 'Content-Type': 'application/json' }
                        }));
                    }

                    return Promise.resolve({
                        ok: true,
                        status: 200,
                        text: function () { return Promise.resolve(EMPTY_ADS); },
                        json: function () { return Promise.resolve({ ad: [] }); },
                        clone: function () { return this; }
                    });
                }

                return nativeFetch.apply(this, arguments);
            };
        }
    }

    function getAdBypassState(player) {
        if (player.__cuboff_ad_state) return player.__cuboff_ad_state;

        var state = {
            active: false,
            restore: null,
            timer: null,
            navTimer: null,
            begin: function (data) {
                state.end();
                cleanAdFields(data);

                if (!data || typeof data !== 'object' || data.iptv) return;

                var hadIptv = has(data, 'iptv');
                var originalIptv = data.iptv;

                state.active = true;
                state.restore = function () {
                    if (hadIptv) {
                        data.iptv = originalIptv;
                    } else if (data.iptv === true) {
                        delete data.iptv;
                    }
                };
                state.timer = setTimeout(state.end, 1500);

                data.iptv = true;
            },
            end: function () {
                state.active = false;

                if (state.timer) {
                    clearTimeout(state.timer);
                    state.timer = null;
                }

                if (state.restore) {
                    state.restore();
                    state.restore = null;
                }
            },
            clearNavTimer: function () {
                if (state.navTimer) {
                    clearTimeout(state.navTimer);
                    state.navTimer = null;
                }
            }
        };

        player.__cuboff_ad_state = state;
        return state;
    }

    function ensurePlayerNavigation() {
        try {
            if (!window.Lampa || !Lampa.Controller || typeof Lampa.Controller.enabled !== 'function') return;

            var enabled = Lampa.Controller.enabled();
            var name = enabled && enabled.name ? String(enabled.name) : '';

            if (name.indexOf('player') === 0 || KEEP_CONTROLLERS[name]) return;

            Lampa.Controller.toggle('player');
        } catch (e) {}
    }

    function installPlayerListenerPatch(player) {
        if (!player.listener || player.listener.__cuboff_send_patched__) return;

        var listener = player.listener;
        var originalSend = listener.send;
        var adBypass = getAdBypassState(player);

        listener.send = function (type, event) {
            if (END_EVENTS[type]) {
                var hadBypass = adBypass.active || !!adBypass.restore;
                adBypass.end();
                adBypass.clearNavTimer();

                if (event && event.data) {
                    cleanAdFields(event.data);
                }

                var endResult = originalSend.apply(this, arguments);

                if (hadBypass && NAV_EVENTS[type]) {
                    ensurePlayerNavigation();
                    adBypass.navTimer = setTimeout(function () {
                        adBypass.navTimer = null;
                        ensurePlayerNavigation();
                    }, 50);
                }

                return endResult;
            }

            if (type === 'create' && event && event.data) {
                adBypass.clearNavTimer();
                adBypass.begin(event.data);
            }

            return originalSend.apply(this, arguments);
        };

        listener.__cuboff_send_patched__ = true;
    }

    function patchPlayer() {
        if (!window.Lampa || !Lampa.Player) {
            playerTries++;

            if (playerTries < 240) {
                setTimeout(patchPlayer, 500);
            }

            return;
        }

        var player = Lampa.Player;
        var adBypass = getAdBypassState(player);

        if (!player.__cuboff_play_patched__ && typeof player.play === 'function') {
            var nativePlay = player.play;

            player.play = function (data) {
                adBypass.clearNavTimer();
                adBypass.begin(data);
                return nativePlay.apply(this, arguments);
            };

            player.__cuboff_play_patched__ = true;
        }

        if (!player.__cuboff_iptv_patched__ && typeof player.iptv === 'function') {
            var nativeIptv = player.iptv;

            player.iptv = function (data) {
                adBypass.clearNavTimer();
                adBypass.end();
                cleanAdFields(data);
                return nativeIptv.apply(this, arguments);
            };

            player.__cuboff_iptv_patched__ = true;
        }

        if (!player.__cuboff_playdata_patched__ && typeof player.playdata === 'function') {
            var nativePlaydata = player.playdata;

            player.playdata = function () {
                var data = nativePlaydata.apply(this, arguments);

                if (!data || typeof data !== 'object') return data;

                cleanAdFields(data);

                if (!adBypass.active || data.iptv) {
                    return data;
                }

                if (!data.__cuboff_pd_active) {
                    data.__cuboff_pd_active = true;
                    data.__cuboff_pd_had = has(data, 'iptv');
                    data.__cuboff_pd_original = data.iptv;
                    data.iptv = true;

                    setTimeout(function () {
                        if (adBypass.active) {
                            if (data.__cuboff_pd_had) {
                                data.iptv = data.__cuboff_pd_original;
                            } else if (data.iptv === true) {
                                delete data.iptv;
                            }
                        }

                        delete data.__cuboff_pd_active;
                        delete data.__cuboff_pd_had;
                        delete data.__cuboff_pd_original;
                    }, 0);
                } else {
                    data.iptv = true;
                }

                return data;
            };

            player.__cuboff_playdata_patched__ = true;
        }

        installPlayerListenerPatch(player);
    }

    function initializeUi() {
        if (document.getElementById('cuboff-fixed-style')) return;

        var style = document.createElement('style');

        style.id = 'cuboff-fixed-style';
        style.type = 'text/css';
        style.innerHTML = [
            '.button--subscribe,',
            '.open--premium,',
            '.open--feed,',
            '.open--notice,',
            '.icon--blink,',
            '.black-friday,',
            '.christmas,',
            '.ad-server,',
            '.ad-bot,',
            '.full-start__button.button--options,',
            '.new-year__button,',
            '.notice--icon',
            '{display:none!important}'
        ].join('');

        (document.head || document.body).appendChild(style);

        if (window.$) {
            setTimeout(function () {
                try {
                    $('.open--feed, .open--premium, .open--notice, .icon--blink, [class*="friday"], [class*="christmas"]').remove();
                } catch (e) {}
            }, 1000);
        }
    }

    function removeAdsOnToggle() {
        if (!window.Lampa || !Lampa.Controller || !Lampa.Controller.listener) return;

        try {
            Lampa.Controller.listener.follow('toggle', function (event) {
                if (event.name !== 'select') return;

                setTimeout(function () {
                    try {
                        if (window.$ && Lampa.Activity && Lampa.Activity.active && Lampa.Activity.active().component === 'full') {
                            $('.ad-server, .ad-bot').remove();
                        }
                    } catch (e) {}
                }, 150);
            });
        } catch (e) {}
    }

    function initializeApp() {
        if (appReadyDone) return;
        appReadyDone = true;

        installNetworkBlocker();
        patchPlayer();
        initializeUi();
        removeAdsOnToggle();

        if (window.$) {
            try {
                $('[data-action="feed"], [data-action="subscribes"], [data-action="myperson"]').remove();
            } catch (e) {}
        }
    }

    function waitForApp() {
        if (window.appready) {
            initializeApp();
            return;
        }

        if (window.Lampa && Lampa.Listener) {
            try {
                Lampa.Listener.follow('app', function (event) {
                    if (event.type === 'ready') initializeApp();
                });
            } catch (e) {}

            setTimeout(function () {
                if (window.appready) initializeApp();
            }, 1500);

            return;
        }

        setTimeout(waitForApp, 500);
    }

    installNetworkBlocker();
    patchPlayer();
    waitForApp();

    window.cuboff = {
        version: VERSION,
        cleanAdFields: cleanAdFields
    };
})();
